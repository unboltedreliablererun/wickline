// The option strategies of "My plans" (option-plans.js) and its practice account: what each holds, and what it can make
// and lose. These five are the ones Binance's stock options allow: it sells an option only against shares or cash that
// it locks, so spreads and other combinations of several options are not among them. No browser-only imports.

/**
 * id → { label, type of option, sign (1: bought, −1: sold), shares: with 100 shares a contract, short: in a sentence,
 * what, when, risk }.
 */
export const KINDS = Object.freeze({
  call: { label: 'Buy a call', type: 'C', sign: 1, shares: false, what: 'You pay for the right to buy 100 shares at the strike.', when: 'You expect a large rise before it expires.', most: 'No limit', least: 'What you paid' },
  put: { label: 'Buy a put', type: 'P', sign: 1, shares: false, what: 'You pay for the right to sell 100 shares at the strike.', when: 'You expect a large fall before it expires.', most: 'The strike less what you paid', least: 'What you paid' },
  covered: { label: 'Covered call', type: 'C', sign: -1, shares: true, what: 'You own 100 shares and are paid for promising to sell them at the strike.', when: 'You hold a healthy stock and expect it to move little or rise slowly.', most: 'The rise up to the strike, and the premium', least: 'The shares\' whole fall, less the premium' },
  secured: { label: 'Cash-secured put', type: 'P', sign: -1, shares: false, what: 'You are paid for promising to buy 100 shares at the strike, with the cash set aside.', when: 'You want the stock anyway, at a lower price than now.', most: 'The premium', least: 'The strike less the premium, if the stock goes to zero' },
  protect: { label: 'Protective put', type: 'P', sign: 1, shares: true, what: 'You own 100 shares and pay for the right to sell them at the strike: an insurance.', when: 'You want to keep shares through a risky time, such as a report.', most: 'No limit, less what you paid', least: 'The fall down to the strike, and what you paid' },
});
/** A plan's or position's strategy; ones from before there were any are a bought call or put. */
export const kindOf = (p) => (Object.hasOwn(KINDS, p?.kind ?? '') ? p.kind : p?.type === 'P' ? 'put' : 'call');
export const rules = (p) => KINDS[kindOf(p)];
/** Whether an option of this strategy is sold first and bought back later. */
export const isSold = (p) => rules(p).sign < 0;
/** What the shares cost, each: typed in, or else the price now. Only for a strategy with shares. */
export const basisOf = (p, price) => (p.basis > 0 ? p.basis : price);

/** The money in it, per share: a sold put's is the cash set aside. basis: what a share cost. */
export const moneyIn = (p, premium, basis) => ({ call: premium, put: premium, covered: basis - premium, secured: p.strike - premium, protect: basis + premium })[kindOf(p)];
/** What it has made per share with the option at `value` and the stock at `at`. */
export const gainOf = (p, premium, basis, value, at) => { const k = rules(p); return k.sign * (value - premium) + (k.shares ? at - basis : 0); };
/** The price of the stock at which it makes nothing at expiry. */
export const evenOf = (p, premium, basis) => ({ call: p.strike + premium, put: p.strike - premium, covered: basis - premium, secured: p.strike - premium, protect: basis + premium })[kindOf(p)];
/** { most, least }: the most it can make (null: no limit) and lose, per share. */
export const limitsOf = (p, premium, basis) => ({
  call: { most: null, least: premium }, put: { most: p.strike - premium, least: premium }, covered: { most: p.strike - basis + premium, least: basis - premium },
  secured: { most: premium, least: p.strike - premium }, protect: { most: null, least: basis + premium - p.strike },
})[kindOf(p)];
