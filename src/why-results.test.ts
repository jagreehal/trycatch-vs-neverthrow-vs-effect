import { err, ok, type AsyncResult } from 'awaitly';
import { describe, expect, it } from 'vitest';

type Receipt = { id: string };
type CardDeclined = { type: 'CARD_DECLINED' };
type ProviderTimeout = { type: 'PROVIDER_TIMEOUT' };
type FraudHold = { type: 'FRAUD_HOLD' };

// The signature names no failures
async function chargeCardThrows(amount: number): Promise<Receipt> {
  if (amount > 1000) throw new Error('Card declined');
  return { id: 'r_1' };
}

async function chargeCard(amount: number): AsyncResult<Receipt, CardDeclined | ProviderTimeout> {
  if (amount > 1000) return err({ type: 'CARD_DECLINED' });
  if (amount < 0) return err({ type: 'PROVIDER_TIMEOUT' });
  return ok({ id: 'r_1' });
}

async function checkout(amount: number): Promise<string> {
  const result = await chargeCard(amount);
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
}

// FraudHold joined the union and this handler missed it
function messageFor(error: CardDeclined | ProviderTimeout | FraudHold): string {
  switch (error.type) {
    case 'CARD_DECLINED':
      return 'Your card was declined';
    case 'PROVIDER_TIMEOUT':
      return 'Try again in a minute';
    default: {
      // @ts-expect-error FraudHold reaches here, so error is not never
      const unhandled: never = error;
      return unhandled;
    }
  }
}

describe('why errors belong in the return type', () => {
  it('throw: the failure only shows up at runtime', async () => {
    await expect(chargeCardThrows(5000)).rejects.toThrow('Card declined');
  });

  it('Result: the caller handles each failure the type names', async () => {
    expect(await checkout(500)).toBe('Receipt r_1');
    expect(await checkout(5000)).toBe('Your card was declined');
    expect(await checkout(-1)).toBe('Try again in a minute');
  });

  it('Result: a new error type fails to compile until handled', () => {
    expect(messageFor({ type: 'CARD_DECLINED' })).toBe('Your card was declined');
  });
});
