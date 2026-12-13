# Four error-handling styles in TypeScript

A payment charge can fail in more than one way. The database can drop mid-transaction. The provider can time out. A caller can send `{amount: "banana"}`. This repo implements the same payment workflow four ways so you can compare how each style puts those failures on the page. Read it as a site, with diagrams you can step through, at [jagreehal.github.io/trycatch-vs-neverthrow-vs-effect](https://jagreehal.github.io/trycatch-vs-neverthrow-vs-effect/).

## Why put errors in the return type

Take a charge function written with `throw`:

```typescript
async function chargeCard(amount: number): Promise<Receipt>
```

The signature promises a `Receipt`. A declined card and a provider timeout appear nowhere in it. You learn about them from the source, the docs, or a production log. Inside `catch (e)`, TypeScript types `e` as `unknown`, so the compiler can't list the failures you skipped.

Return the failure as a value instead:

```typescript
async function chargeCard(
  amount: number,
): AsyncResult<Receipt, CardDeclined | ProviderTimeout>
```

The caller now holds a value it must open before it reaches the receipt:

```typescript
const result = await chargeCard(500);
if (!result.ok) {
  switch (result.error.type) {
    case 'CARD_DECLINED':
      return 'Your card was declined';
    case 'PROVIDER_TIMEOUT':
      return 'Try again in a minute';
    default: {
      const unhandled: never = result.error;
      return unhandled;
    }
  }
}
return `Receipt ${result.value.id}`;
```

TypeScript blocks `result.value` until you check `result.ok`. Add `FraudHold` to the error union next month, and the `never` line stops compiling until you handle it. With `throw`, the same change compiles and ships. [why-results.test.ts](./src/why-results.test.ts) holds both versions and proves the compile error.

```mermaid
flowchart TB
    subgraph thrown [With throw]
        direction TB
        T1["chargeCard returns Promise of Receipt"] --> T2{Did it throw?}
        T2 -->|No| T3[Receipt]
        T2 -->|Yes| T4["catch: e is unknown"]
        T4 --> T5[Guess with instanceof, or crash]
    end

    subgraph returned [With a Result]
        direction TB
        R1["chargeCard returns Result of Receipt, CardDeclined or ProviderTimeout"] --> R2{result.ok?}
        R2 -->|true| R3[result.value]
        R2 -->|false| R4["switch on result.error.type"]
        R4 --> R5[Compiler checks every case]
    end

    classDef bad fill:#fecaca,stroke:#b91c1c,color:#111
    classDef good fill:#bbf7d0,stroke:#15803d,color:#111
    class T5 bad
    class R5 good
```

Results hold the failures you expect: a declined card, a timeout, a lock another request holds. Bugs, such as reading a property of `undefined`, still throw, and a `catch` at the HTTP boundary turns them into a 500. The Result libraries below keep that split and differ in where a bug lands. Awaitly's `run()` wraps it as `UnexpectedError`, and Effect records it as a defect.

## One function, four signatures

```typescript
function divideThrow(a: number, b: number): number {
  if (b === 0) throw new Error('Division by zero');
  return a / b;
}
```

```typescript
import { Result as NtResult, ok as ntOk, err as ntErr } from 'neverthrow';

function divideNeverthrow(a: number, b: number): NtResult<number, Error> {
  return b === 0 ? ntErr(new Error('Division by zero')) : ntOk(a / b);
}
```

```typescript
import { Effect } from 'effect';

const divideEffect = (a: number, b: number) =>
  b === 0 ? Effect.fail(new Error('Division by zero')) : Effect.succeed(a / b);
```

```typescript
import { ok, err, type Result } from 'awaitly';

function divideAwaitly(
  a: number,
  b: number
): Result<number, { type: 'DIVISION_BY_ZERO' }> {
  return b === 0 ? err({ type: 'DIVISION_BY_ZERO' }) : ok(a / b);
}
```

- try/catch: `number`. Failure is a throw.
- neverthrow: `Result<number, Error>`.
- Effect: `Effect<number, Error, never>`. A computation that can fail. Effect calls the middle slot, `E`, the error channel.
- Awaitly: `Result<number, { type: 'DIVISION_BY_ZERO' }>`. Same Result shape as neverthrow; errors are tagged.

## The payment workflow

You cannot lose a penny or charge anyone twice. Classify the failures before you pick a library:

1. **Domain** (`ValidationError`): `{amount: "banana"}`. Return a clear message.
2. **Concurrency** (`IdempotencyConflict`): a client retries and races a lock.
3. **Dependency** (`ProviderUnavailable`, `Timeout`): the provider is down. Retry or fail over.
4. **Infrastructure** (`PersistError`): your database fell over. Page someone.
5. **Bugs**: `undefined is not a function`. These still throw.

A provider 4xx sits on the dependency boundary. Core logic often treats it as a hard fail.

Judge each approach on two questions you can answer from the source: can you see the failure modes, and does the signature name them? Composing two failing functions is the third.

```mermaid
graph TD
    A[Raw Payment Request] --> B[Validate Input]
    B -->|Valid| C[Check for Existing Payment]
    B -->|Invalid| X1[Domain: ValidationError]

    C -->|Found| D[Return Existing Payment ID]
    C -->|Not Found| E[Acquire Lock]

    E -->|Success| F[Call Payment Provider]
    E -->|Failed| X2[Concurrency: IdempotencyConflict]

    F -->|Success| G[Persist Payment]
    F -->|4xx Error| X3[Dependency: ProviderRejected 4xx]
    F -->|5xx/Timeout| H[Retry Logic]

    H -->|Retry Success| G
    H -->|All Retries Failed| I[Persist Failure Record]
    I --> X4[Dependency: ProviderUnavailable]

    G -->|Success| J[Return Payment ID]
    G -->|Failed| X5[Infrastructure: PersistError]

    classDef domain fill:#fde68a,stroke:#b45309,color:#111
    classDef concurrency fill:#c7d2fe,stroke:#4338ca,color:#111
    classDef dependency fill:#fecaca,stroke:#b91c1c,color:#111
    classDef infra fill:#e5e7eb,stroke:#374151,color:#111
    classDef done fill:#bbf7d0,stroke:#15803d,color:#111
    class X1 domain
    class X2 concurrency
    class X3,X4 dependency
    class X5 infra
    class D,J done
```


All four implementations live in this repo. A shared test suite runs them.

## At a glance


| Approach       | Where failures show      | Errors in the signature   | Cost                                                                                      |
| -------------- | ------------------------ | ------------------------- | ----------------------------------------------------------------------------------------- |
| **try/catch**  | Hidden in `catch`        | No: `Promise<T>`          | Built into the language                                                                   |
| **neverthrow** | `Err` in the chain       | `Result<T, E>`            | 1.94 KB gzipped for `ok`/`err`; you write retries; no release since Feb 2025              |
| **Effect**     | Error channel            | `Effect<A, E, R>`         | A runtime. `Effect.succeed` alone is 27.9 KB gzipped.                                     |
| **Awaitly**    | `ok: false` on the value | `Result<T, E>`            | 1.31 KB gzipped for `awaitly/result`. Full `awaitly` (run, workflows) is 18.1 KB gzipped. |


try/catch is fastest to type. neverthrow and Awaitly both put `ok`/`err` Results in the signature; neverthrow chains methods, Awaitly stays on async/await. Effect has you draw a blueprint of the program, then a runtime builds and runs it, with layers, fibers, and schedules in the same model.

## Four styles


### try/catch

try/catch is a safety net. You write the success path as if nothing fails. When something throws, it falls down the stack until a `catch` stops it. The net stops anything, so it can't tell you what fell: inside `catch`, the error is `unknown`.

```typescript
async function makePayment(data: unknown): Promise<{ paymentId: string }> {
  const payment = validatePayment(data); // throws ValidationError
  const charge = await chargeCustomer(payment); // throws ProviderUnavailable
  await saveToDatabase(charge); // throws PersistError
  return { paymentId: charge.id };
}
```

The caller sorts out the failures at the HTTP boundary:

```typescript
app.post('/pay', async (req, res) => {
  try {
    res.json(await makePayment(req.body));
  } catch (e) {
    // e is unknown, so TypeScript can't say which failure this is
    if (e instanceof ValidationError) return res.status(400).json({ error: e.message });
    if (e instanceof ProviderUnavailable) return res.status(503).json({ error: e.message });
    res.status(500).json({ error: 'Internal error' });
  }
});
```

**Use when** the operation is small, you are prototyping, or you sit at a system boundary.

**Costs:** `Promise<{ paymentId: string }>` names none of the five failures. The handler above forgot `IdempotencyConflict`, and it compiles. A client that retries and races the lock gets a 500.

```mermaid
flowchart TD
    subgraph happy [Happy path]
        P1[Validate]
        P2[Check duplicates]
        P3[Acquire lock]
        P4[Call provider]
        P5[Persist]
        P6[Success]
        P1 --> P2 --> P3 --> P4 --> P5 --> P6
    end

    subgraph net [catch]
        N1[ValidationError]
        N2[IdempotencyConflict]
        N3[ProviderUnavailable]
        N4[PersistError]
    end

    P1 -.-> N1
    P2 -.-> N2
    P4 -.-> N3
    P5 -.-> N4
```


---


### neverthrow

neverthrow runs your code on two tracks. Each step returns `ok(value)` or `err(error)`. An `Ok` moves on to the next step; the first `Err` switches to the error track and skips the rest. The compiler tracks the error type. The `ok`/`err` Result shape matches Awaitly.

```typescript
import { Result, ok, err } from 'neverthrow';

async function makePayment(
  data: unknown
): Promise<Result<PaymentSuccess, PaymentError>> {
  const validationResult = validatePayment(data);
  if (validationResult.isErr()) {
    return err(validationResult.error);
  }

  const chargeResult = await chargeCustomer(validationResult.value);
  if (chargeResult.isErr()) {
    return err(chargeResult.error);
  }

  return ok({ success: true });
}
```

Short pipelines read as method chains:

```typescript
return parse(raw)
  .andThen((input) => checkExisting(db, input))
  .andThen((input) => acquireLock(db, input))
  .andThen((input) => callProvider(provider, input))
  .andThen((response) => persistSuccess(db, input, response))
  .orElse((error) => handleSpecificErrors(error));
```

This repo's `checkoutNeverthrow` sits three levels deep for six steps because earlier values must stay in scope. neverthrow ships `safeTry` (generators) to flatten that.

**Use when** business logic has several failure modes and the team already writes method chains.

**Costs:** long flows nest, or you adopt `safeTry`. Retries, timeouts, and resume are yours to write. Gzip for `ok`/`err` is 1.94 KB; Awaitly's Result-only entry (`awaitly/result`) is 1.31 KB.

**Maintenance (checked 28 November 2026):** the last release is v8.2.0, published 21 February 2025, and the last push to the repository was 14 February 2026. The repository isn't archived, and it has 95 open issues and pull requests. Check the [repository](https://github.com/supermacro/neverthrow) before you adopt it in a new project.

```mermaid
flowchart LR
    V[parse] -->|Ok| C[checkExisting]
    C -->|Ok| L[acquireLock]
    L -->|Ok| P[callProvider]
    P -->|Ok| S[persistSuccess]
    S -->|Ok| Done([Ok: payment ID])
    V -->|Err| E([Err skips the remaining steps])
    C -->|Err| E
    L -->|Err| E
    P -->|Err| E
    S -->|Err| E
    E --> H[orElse handles it]

    classDef ok fill:#bbf7d0,stroke:#15803d,color:#111
    classDef err fill:#fecaca,stroke:#b91c1c,color:#111
    class Done ok
    class E err
```


---


### Effect

An Effect is a blueprint. `Effect.gen` draws the plan: the services it needs, the errors it can raise, how long each step may take. Nothing runs while you draw. You hand the blueprint to the runtime, and the runtime builds and runs it.

```typescript
import { Effect } from 'effect';

const makePayment = (data: unknown) =>
  Effect.gen(function* () {
    const payment = yield* validatePayment(data);
    const result = yield* chargeCustomer(payment);
    yield* saveToDatabase(result);
    return { success: true };
  }).pipe(
    Effect.timeout(5000),
    Effect.withLogSpan('payment')
  );
```

`validatePayment`, `chargeCustomer`, and `saveToDatabase` return blueprints too, and `yield*` joins them into one larger plan.

Because the blueprint is a value, you can add to it before it runs. A retry policy is one more line on the plan:

```typescript
const retryPolicy = Schedule.exponential(200).pipe(
  Schedule.jittered,
  Schedule.recurs(3)
);

const program = callProvider.pipe(
  Effect.timeout(2000),
  Effect.retry(retryPolicy)
);
```

A `Layer` supplies the parts the blueprint asks for. Production provides Postgres and the payment provider; tests provide in-memory fakes and build the same blueprint.

**Use when** you want one policy style across the app, swappable services, or fibers and structured concurrency.

**Costs:** Effect is a runtime. You get more from it as more of the call graph moves inside it, and one Effect module in a Promise codebase pays the learning cost for little return. This repo pins `effect@4.2.1`; pin yours too. `Effect.succeed` alone is 27.9 KB gzipped.

```mermaid
flowchart LR
    D["Draw the blueprint: Effect.gen"] --> P["Add to it: timeout, retry"]
    P --> L{Supply parts with a Layer}
    L -->|Live| LD[Postgres, payment provider]
    L -->|Test| LT[In-memory fakes]
    LD --> R["Runtime builds and runs it: Effect.runPromiseExit"]
    LT --> R
    R --> X{{"Exit: success, typed failure, or defect"}}
```


`pnpm analyze:effect` draws the error channel of `createPaymentEffect` from source. See [static-analysis.md](./src/comparison/static-analysis.md).

---


### Awaitly

Awaitly reads like a conductor's score. You list the steps up front in a `deps` object, and `ErrorsOf<typeof deps>` collects every error those steps can return. Each step returns `ok(value)` or `err(error)`, and you `await` it like any promise. The `ok`/`err` Result shape matches neverthrow. Results are plain objects (`result.ok`, `result.value`), so `JSON.stringify` and worker boundaries keep them intact.

```typescript
import { ok, type AsyncResult, type ErrorsOf } from 'awaitly';

const processPayment = async (
  data: unknown,
): AsyncResult<{ success: true }, ErrorsOf<typeof deps>> => {
  const paymentResult = await deps.validatePayment(data);
  if (!paymentResult.ok) return paymentResult;

  const chargeResult = await deps.chargeCustomer(paymentResult.value);
  if (!chargeResult.ok) return chargeResult;

  const saveResult = await deps.saveToDatabase(chargeResult.value);
  if (!saveResult.ok) return saveResult;

  return ok({ success: true });
};
```

```mermaid
flowchart TD
    A["await validatePayment"] --> A1{ok?}
    A1 -->|true| B["await chargeCustomer"]
    B --> B1{ok?}
    B1 -->|true| C["await saveToDatabase"]
    C --> C1{ok?}
    C1 -->|true| OK(["ok: success"])
    A1 -->|false| RET(["return the failed Result"])
    B1 -->|false| RET
    C1 -->|false| RET

    classDef ok fill:#bbf7d0,stroke:#15803d,color:#111
    classDef err fill:#fecaca,stroke:#b91c1c,color:#111
    class OK ok
    class RET err
```

`run(deps, fn)` unwraps those checks. `createWorkflow()` adds named steps, cache keys, and resume. Those APIs are in [ADVANCED.md](./ADVANCED.md) and [workflow-version.test.ts](./src/workflow-version.test.ts).

**Use when** you want typed Results in async/await, and add a workflow wrapper later if you need cache keys or resume.

**Costs:** `createWorkflow` and durable resume are a second surface on top of Results. Gzip is 1.31 KB for `awaitly/result` and 18.1 KB for the full `awaitly` package. You set retries and timeouts per step, as step options. Interop with neverthrow needs a wrapper because neverthrow uses `.isOk()` methods.

---


## Matching the tool to the job

**try/catch.** Small scripts, prototypes, HTTP handlers, event listeners. You accept hidden errors in core logic.

**neverthrow.** Several failure modes, method chaining, a 1.94 KB Result type. You will write retry and resume yourself, or call `safeTry` when chains nest. It has had no release since February 2025, so check its status before you start a new project on it.

**Effect.** Layers, fibers, one Schedule/Layer policy style, a team that will learn the runtime and track v4 while it ships.

**Awaitly.** The same Result model as neverthrow, kept on async/await. 1.31 KB if you import `awaitly/result`. Workflows, cache keys, and durable resume come from separate imports you add later.

```mermaid
flowchart TD
    Start([Where does this code run?]) --> Edge{HTTP handler, listener, or script?}
    Edge -->|Yes| TC[try/catch at the edge]
    Edge -->|No, domain logic| Sig{Want failures in the signature?}
    Sig -->|No| TC
    Sig -->|Yes| Runtime{Want retries, services, and concurrency in one runtime?}
    Runtime -->|Yes| EF[Effect]
    Runtime -->|No| Style{How do you write async code?}
    Style -->|Method chains| NT[neverthrow]
    Style -->|async/await| AW[Awaitly]
```


After that choice, orchestration is a second question on the library you already picked:

- neverthrow: write retry, timeout, and resume as helpers.
- Effect: you already have `Schedule`, `Layer`, and `Stream`.
- Awaitly: add `createWorkflow` / `awaitly/durable` if cache keys or resume show up.

Production code mixes these. try/catch at the process boundary, Results in the domain, policies where a timeout or retry is part of the contract.

## Static analysis

Two of the four ship an analyzer that reads TypeScript and prints diagrams. `awaitly-analyze` maps workflow steps and error edges. `effect-analyze` maps services, the error channel, and project-wide lints (`--error-channel`, `--lint-source`).

```bash
pnpm analyze:awaitly   # workflow diagram from the running source
pnpm analyze:explain   # walkthrough of each Effect program
pnpm analyze:audit     # Effect adoption audit
pnpm analyze:errors    # error types in src
pnpm analyze:lint      # source lints
pnpm analyze:check     # fail CI if a diagram is not deterministic
```

Output from this repo: [static-analysis.md](./src/comparison/static-analysis.md).

## More in this repo

- [ADVANCED.md](./ADVANCED.md): full payment implementations, migration, performance numbers
- [static-analysis.md](./src/comparison/static-analysis.md): analyzer output
- [src/](./src/): working examples of all four
- `pnpm install && pnpm test`

The files under [src/integrations/](./src/integrations/) cover Awaitly with Zod, Prisma, React Query, and a neverthrow migration path. neverthrow and Effect cover those stacks in their own docs.

## Costs, in one place

- **try/catch:** you will miss a `catch`. The type system will not help.
- **neverthrow:** you will write retry, timeout, and resume, or live without them, on a library with no release since February 2025.
- **Effect:** you will learn a runtime and pin a moving v4.
- **Awaitly:** you will add `createWorkflow` and durable APIs the day cache keys or resume matter, and the bundle grows from 1.31 KB to 18.1 KB gzipped.

The tests in `src/` run each style on the same payment flow, so you can weigh these costs against real code.