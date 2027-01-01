/**
 * Which sign-in buttons a build shows, and in what order (F-091). Pure, so the decision can be
 * tested — it is the difference between a person reaching their account and silently making a
 * second one, and it is easy to break by editing a conditional in a render block.
 *
 * An account belongs to the person, not to the store they installed from, so each build offers
 * every provider it can actually run, with the store's own first:
 *
 *   Amazon build   Amazon, Google, Apple — Google through the browser, since Fire OS has no
 *                                          Play Services and the native module cannot run
 *   Play build     Google, Apple, Amazon
 *   iOS build      Apple, Google          — no Amazon, by decision rather than capability
 *
 * The iOS omission is deliberate and is the one place a provider that *would* work is left out:
 * Login with Amazon is a browser flow and runs there fine. The cost is that an account made with
 * Amazon on a Fire tablet cannot be reached from an iPhone — the one gap left in the matrix.
 *
 * After the store's own, Google comes before Apple on both Android builds (owner's decision,
 * 2026-10-12): on an Android device it is the account more people have.
 */
export type Provider = 'google' | 'apple' | 'amazon';

export interface ProviderContext {
  /** The Amazon Appstore build (EXPO_PUBLIC_STORE=amazon). */
  isAmazonBuild: boolean;
  isIOS: boolean;
  /** Apple is native on iOS, and elsewhere needs a configured Services ID. */
  canApple: boolean;
  /**
   * Outside the Amazon build this waits for the hardened Amazon flow: the original one brings the
   * authorization code back on a custom scheme, which any installed Android app may claim.
   */
  canAmazon: boolean;
  /**
   * Google on the Amazon build, through the browser flow (F-093). The native module needs Play
   * Services, which Fire OS does not have, so on that build this is the only way Google works —
   * and without it an account made with Google on a phone is unreachable from a Fire tablet.
   * Everywhere else the native sheet is used and this is irrelevant.
   */
  canGoogleWeb: boolean;
}

export function providerOrder({ isAmazonBuild, isIOS, canApple, canAmazon, canGoogleWeb }: ProviderContext): Provider[] {
  if (isAmazonBuild) {
    return [canAmazon ? 'amazon' : null, canGoogleWeb ? 'google' : null, canApple ? 'apple' : null]
      .filter(Boolean) as Provider[];
  }
  if (isIOS) return [...(canApple ? ['apple' as Provider] : []), 'google'];
  return ['google', ...(canApple ? ['apple' as Provider] : []), ...(canAmazon ? ['amazon' as Provider] : [])];
}

/** F-226: the remembered provider alone, or all of them when it is not one this build can run. */
export function rememberedFirst(order: Provider[], only: Provider | null | undefined): Provider[] {
  return only && order.includes(only) ? [only] : order;
}
