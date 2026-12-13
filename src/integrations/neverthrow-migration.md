# Migrating from neverthrow to Awaitly

Awaitly-only note. Stay on neverthrow if method chaining is how the team writes Results and you do not need step keys or resume. This page is for teams that already decided to move.

Awaitly matches neverthrow at `ok`/`err` / `AsyncResult`. `run(deps, fn)` and workflows are extra.

## Why someone moves

Same Result model, data-first `andThen`/`map` instead of methods, and optional `createWorkflow` for keys and resume. neverthrow stays smaller if you never take those extras (1.94 KB gzipped for `ok`/`err` vs 18.1 KB for full `awaitly`).

## Drop-in replacement (no workflows)

```typescript
// neverthrow
import { ok, err, ResultAsync } from 'neverthrow';

const fetchUser = (id: string): ResultAsync<User, 'NOT_FOUND' | 'FETCH_ERROR'> =>
  ResultAsync.fromPromise(api.getUser(id), () => 'FETCH_ERROR').andThen((user) =>
    user ? ok(user) : err('NOT_FOUND'),
  );

const result = await fetchUser('1')
  .andThen((user) => fetchPosts(user.id))
  .map((posts) => posts.length);

// awaitly Level 1: same functions, plain async Results (tagged errors)
import { ok, err, andThen, map, type AsyncResult } from 'awaitly';

const fetchUserAwaitly = async (
  id: string,
): AsyncResult<User, { type: 'NOT_FOUND' } | { type: 'FETCH_ERROR' }> => {
  try {
    const user = await api.getUser(id);
    return user ? ok(user) : err({ type: 'NOT_FOUND' });
  } catch {
    return err({ type: 'FETCH_ERROR' });
  }
};

const userResult = await fetchUserAwaitly('1');
const postsResult = userResult.ok
  ? await fetchPosts(userResult.value.id)
  : userResult;
const resultAwaitly = map(postsResult, (posts) => posts.length);
```

No `run()`, no `step()`, no `createWorkflow()`. Swap imports and keep your error types.

## When to add run()

Use `run(deps, fn)` when a multi-step flow gets repetitive `if (!result.ok) return result` checks:

```typescript
import { run } from 'awaitly';

const result = await run({ fetchUserAwaitly, fetchPosts }, async (s) => {
  const user = await s.fetchUserAwaitly('1');
  const posts = await s.fetchPosts(user.id);
  return posts.length;
});
```

## Quick Comparison (manual vs run)

```typescript
// neverthrow: method chaining throughout
const result = await fetchUser('1')
  .andThen((user) => fetchPosts(user.id))
  .map((posts) => posts.length);

// awaitly non-run: manual checks + ErrorsOf
import { ok, type AsyncResult, type ErrorsOf } from 'awaitly';

const deps = { fetchUserAwaitly, fetchPosts };
type LoadErrors = ErrorsOf<typeof deps>;

const level1 = async (): AsyncResult<number, LoadErrors> => {
  const userResult = await deps.fetchUserAwaitly('1');
  if (!userResult.ok) return userResult;
  const postsResult = await deps.fetchPosts(userResult.value.id);
  if (!postsResult.ok) return postsResult;
  return ok(postsResult.value.length);
};

// awaitly run(deps, fn): early exit without if-checks
import { run } from 'awaitly';

const level2 = await run({ fetchUserAwaitly, fetchPosts }, async (s) => {
  const user = await s.fetchUserAwaitly('1');
  const posts = await s.fetchPosts(user.id);
  return posts.length;
});
```

## Side-by-Side API Comparison

| neverthrow | Awaitly | Notes |
| :--- | :--- | :--- |
| `ok(value)` | `ok(value)` | Identical |
| `err(error)` | `err(error)` | Identical |
| `Result<T, E>` | `Result<T, E>` | Identical structure |
| `ResultAsync<T, E>` | `AsyncResult<T, E>` | Type alias for `Promise<Result<T, E>>` |
| `.isOk()` / `.isErr()` | `result.ok` | Boolean property |
| `.value` / `.error` | `result.value` / `result.error` | Direct access when `ok` is checked |
| `.andThen(fn)` | Manual checks, sync `andThen`, or `run(deps, fn)` | Sync combinators only; async via manual / `run` |
| `.map(fn)` | `map(result, fn)` | Data-first combinator (sync Result) |
| `.mapErr(fn)` | `mapError(result, fn)` | Data-first combinator |
| `.orElse(fn)` | Manual check or `match()` | More explicit |
| `ResultAsync.combine([])` | `allAsync([])` | Parallel execution |
| `ResultAsync.fromPromise()` | `tryAsync()` or `step.try()` | `tryAsync` at Result layer; `step.try()` in workflows |
| N/A | `ErrorsOf<typeof deps>` | Derive error unions from a deps object |
| N/A | `run(deps, fn)` | Composition without workflows |
| N/A | `createWorkflow()` | Caching, resume, auto error inference |
| N/A | `step.retry()` | Built-in retries |
| N/A | `createSagaWorkflow()` | Compensation/rollback |

## Migration Strategies

### Strategy 1: Parallel adoption

Keep neverthrow in existing code, use Awaitly in new modules:

```typescript
// Existing code: Keep neverthrow (no changes needed)
// src/legacy/user-service.ts
import { ok, err, ResultAsync } from 'neverthrow';

export const getUser = (id: string): ResultAsync<User, 'NOT_FOUND'> =>
  ResultAsync.fromPromise(db.findUser(id), () => 'NOT_FOUND');

// New code: Use Awaitly
// src/features/checkout/workflow.ts
import { createWorkflow } from 'awaitly';
import { getUser } from '@/legacy/user-service'; // Import neverthrow function

// Interop helper
const fromNeverthrow = async <T, E>(
  result: ResultAsync<T, E>
): AsyncResult<T, E> => {
  const r = await result;
  return r.isOk() ? ok(r.value) : err(r.error);
};

// New workflow using both
const checkoutWorkflow = createWorkflow('checkout', {
  validateCart,
  processPayment,
});

const result = await checkoutWorkflow.run(async ({ step, deps }) => {
  // Use legacy neverthrow function via interop
  const user = await step('getUser', () => fromNeverthrow(getUser(userId)));

  // Use new Awaitly functions
  const cart = await step('validateCart', () => deps.validateCart(user.id));
  const payment = await step('processPayment', () => deps.processPayment(cart));

  return { orderId: payment.id };
});
```

### Strategy 2: Function-by-Function Migration

Convert individual functions when you touch them:

```typescript
// Before: neverthrow
import { ok, err, ResultAsync } from 'neverthrow';

const validateEmail = (email: string): Result<string, 'INVALID_EMAIL'> =>
  email.includes('@') ? ok(email) : err('INVALID_EMAIL');

const createUser = (data: UserInput): ResultAsync<User, CreateUserError> =>
  validateEmail(data.email)
    .asyncAndThen(email =>
      ResultAsync.fromPromise(
        db.createUser({ ...data, email }),
        () => 'DB_ERROR'
      )
    );

// After: Awaitly
import { ok, err, run, type Result } from 'awaitly';

const validateEmail = (
  email: string
): Result<string, { type: 'INVALID_EMAIL' }> =>
  email.includes('@') ? ok(email) : err({ type: 'INVALID_EMAIL' });

const createUser = (data: UserInput) =>
  run<User, { type: 'INVALID_EMAIL' } | { type: 'DB_ERROR' }>(async ({ step }) => {
    const email = await step('validateEmail', () => validateEmail(data.email));

    const user = await step.try(
      'createUser',
      () => db.createUser({ ...data, email }),
      { error: { type: 'DB_ERROR' } }
    );

    return user;
  });
// createUser(...) resolves to
//   AsyncResult<User, { type: 'INVALID_EMAIL' } | { type: 'DB_ERROR' } | UnexpectedError>
```

### Strategy 3: Module-by-Module Rewrite

When refactoring a module, convert the entire module to Awaitly:

```typescript
// Before: src/services/payment.ts (neverthrow)
import { ok, err, ResultAsync } from 'neverthrow';

export const validatePayment = (data: unknown): Result<PaymentInput, ValidationError> => { ... };
export const chargeCard = (input: PaymentInput): ResultAsync<ChargeResult, ChargeError> => { ... };
export const recordTransaction = (charge: ChargeResult): ResultAsync<Transaction, DbError> => { ... };

export const processPayment = (data: unknown): ResultAsync<Transaction, ProcessPaymentError> =>
  validatePayment(data)
    .asyncAndThen(chargeCard)
    .andThen(recordTransaction);

// After: src/services/payment.ts (Awaitly)
import { ok, err, createWorkflow, type AsyncResult } from 'awaitly';

export const validatePayment = (data: unknown): Result<PaymentInput, ValidationError> => { ... };
export const chargeCard = async (input: PaymentInput): AsyncResult<ChargeResult, ChargeError> => { ... };
export const recordTransaction = async (charge: ChargeResult): AsyncResult<Transaction, DbError> => { ... };

// Error type automatically inferred!
export const processPayment = createWorkflow('processPayment', {
  validatePayment,
  chargeCard,
  recordTransaction,
});

// Usage
const result = await processPayment.run(async ({ step, deps }) => {
  const input = await step('validatePayment', () => deps.validatePayment(data));
  const charge = await step('chargeCard', () => deps.chargeCard(input));
  const transaction = await step('recordTransaction', () => deps.recordTransaction(charge));
  return transaction;
});
// result.error type: ValidationError | ChargeError | DbError | UnexpectedError
```

## Interop Utilities

Copy these helpers to your project for seamless interop:

```typescript
// src/lib/neverthrow-interop.ts
import { Result as NtResult, ResultAsync as NtResultAsync, ok as ntOk, err as ntErr } from 'neverthrow';
import { ok, err, type Result, type AsyncResult } from 'awaitly';

/**
 * Convert neverthrow Result to Awaitly Result
 */
export const fromNeverthrowResult = <T, E>(result: NtResult<T, E>): Result<T, E> =>
  result.isOk() ? ok(result.value) : err(result.error);

/**
 * Convert neverthrow ResultAsync to Awaitly AsyncResult
 */
export const fromNeverthrow = async <T, E>(
  result: NtResultAsync<T, E>
): AsyncResult<T, E> => {
  const r = await result;
  return r.isOk() ? ok(r.value) : err(r.error);
};

/**
 * Convert Awaitly Result to neverthrow Result
 */
export const toNeverthrowResult = <T, E>(result: Result<T, E>): NtResult<T, E> =>
  result.ok ? ntOk(result.value) : ntErr(result.error);

/**
 * Convert Awaitly AsyncResult to neverthrow ResultAsync
 */
export const toNeverthrow = <T, E>(
  result: AsyncResult<T, E>
): NtResultAsync<T, E> =>
  NtResultAsync.fromPromise(
    result.then(r => {
      if (!r.ok) throw r.error;
      return r.value;
    }),
    (e) => e as E
  );

/**
 * Wrap a neverthrow function for use in Awaitly workflows
 */
export const wrapNeverthrow = <Args extends unknown[], T, E>(
  fn: (...args: Args) => NtResultAsync<T, E>
) => async (...args: Args): AsyncResult<T, E> => {
  return fromNeverthrow(fn(...args));
};
```

Usage in workflows:

```typescript
import { fromNeverthrow, wrapNeverthrow } from '@/lib/neverthrow-interop';
import { legacyFetchUser } from '@/legacy/user-service'; // neverthrow function

// Option 1: Inline conversion
const user = await step('getUser', () => fromNeverthrow(legacyFetchUser(id)));

// Option 2: Pre-wrap the function
const fetchUser = wrapNeverthrow(legacyFetchUser);
const user = await step('getUser', () => fetchUser(id));
```

## When to keep neverthrow

Stay if the code works, the team prefers `.andThen().map()`, you do not need step keys or resume, or your public API already exposes neverthrow types.

## Migration Checklist

### Phase 1: Setup (Day 1)
- [ ] Install awaitly: `npm install awaitly`
- [ ] Create interop utilities file
- [ ] Identify one new feature to build with Awaitly

### Phase 2: Parallel Usage (Weeks 1-4)
- [ ] Build new features with Awaitly
- [ ] Use interop helpers when calling neverthrow functions
- [ ] Document patterns that work well

### Phase 3: Gradual Migration (Ongoing)
- [ ] When touching existing neverthrow code, consider converting
- [ ] Prioritize modules that benefit from workflows, retries, or caching
- [ ] Keep stable, working neverthrow code as-is

### Phase 4: Cleanup (Optional)
- [ ] Remove neverthrow from modules that no longer import it
- [ ] Remove interop utilities when no longer needed
- [ ] Consider removing the neverthrow dependency

## Common Patterns Migration

### Chained Operations

```typescript
// neverthrow
fetchUser(id)
  .andThen(user => fetchPosts(user.id))
  .andThen(posts => enrichPosts(posts))
  .map(posts => posts.filter(p => p.published))
  .mapErr(e => new ApiError(e));

// awaitly
await run({ fetchUser, fetchPosts, enrichPosts }, async (s) => {
  const user = await s.fetchUser(id);
  const posts = await s.fetchPosts(user.id);
  const enriched = await s.enrichPosts(posts);
  return enriched.filter(p => p.published);
});
```

### Error Recovery

```typescript
// neverthrow
fetchUser(id)
  .orElse(error =>
    error === 'NOT_FOUND'
      ? ok(defaultUser)
      : err(error)
  );

// awaitly
const userResult = await fetchUser(id);
const user = !userResult.ok && userResult.error === 'NOT_FOUND'
  ? defaultUser
  : await step('getUser', () => userResult);
```

### Parallel Execution

```typescript
// neverthrow
ResultAsync.combine([
  fetchUser(userId),
  fetchPosts(userId),
  fetchComments(userId),
]);

// awaitly (name first, then operations object)
await step.all('Fetch user data', {
  user: () => fetchUser(userId),
  posts: () => fetchPosts(userId),
  comments: () => fetchComments(userId),
});

// Or for dynamic arrays, wrap in step() with allAsync:
const users = await step('fetchUsers', () => allAsync(ids.map(id => fetchUser(id))));
```

### Wrapping Throwing Code

```typescript
// neverthrow
ResultAsync.fromPromise(
  riskyOperation(),
  (e) => new CustomError(String(e))
);

// awaitly (step ID first, then thunk, then options)
await step.try('riskyOp', () => riskyOperation(), {
  error: { type: 'OPERATION_FAILED' },
});
```

## Tips

1. **Start with new code**: Don't rush to rewrite working neverthrow code
2. **Use interop wherever you need it**: The helpers have minimal overhead
3. **Leverage workflows**: The real value of Awaitly is in `createWorkflow` for complex flows
4. **Keep types explicit during migration**: Add return types to catch interop issues early
5. **Test each converted module**: Both libraries have the same Result semantics, and small bugs can still creep in
