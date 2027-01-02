// "Which strategy?" in My plans (option-plans.js): the five strategies side by side, and how selling options did in tests.

import { KINDS } from './option-kinds.js';

const TESTS = [ // holding, calls sold 5% and 10% over the price, puts sold 5% under it: % a year and the largest drop
  ['20 big stocks, 2010–2022', '13% (20%)', '13% (19%)', '13% (20%)', '4% (18%)'],
  ['20 big stocks, 1991–2009', '15% (44%)', '13% (39%)', '14% (41%)', '4% (30%)'],
  ['100 most traded, 2010–2017', '11% (17%)', '12% (13%)', '12% (15%)', '4% (9%)'],
  ['Only after a 30% fall, 2010–2022', '−8% (89%)', '−8% (82%)', '−7% (84%)', '−7% (73%)'],
  ['Only after a 30% fall, 1991–2009', '9% (83%)', '−1% (83%)', '1% (81%)', '−4% (76%)'],
  ['Same, 100 most traded, 2010–2017', '−5% (69%)', '−7% (64%)', '−5% (64%)', '−7% (57%)'],
];

export function strategyGuide() {
  return `<section class="pl-card pl-guide"><div class="pl-head"><b>Which strategy?</b><span class="spacer"></span><button class="sc-stat link" data-pl="guide">Close</button></div>
    <div class="pr-scroll"><table class="ev-table"><thead><tr><th>Strategy</th><th>What you do</th><th>When it fits</th><th>Most you can make</th><th>Most you can lose</th></tr></thead><tbody>${Object.values(KINDS).map((k) => `<tr><td><b>${k.label}</b></td><td>${k.what}</td><td>${k.when}</td><td>${k.most}</td><td>${k.least}</td></tr>`).join('')}</tbody></table></div>
    <div class="pl-more"><div><h4>Good to know before you sell options</h4><p>A contract is 100 shares. A covered call or protective put needs all 100, and a cash-secured put needs the cash for them: $1,500 at a strike of $15, but $14,000 at $140.</p><p>Selling brings a small, frequent gain and now and then a large loss. A covered call keeps the whole fall of the shares and gives away a strong recovery, so it fits a healthy stock better than one you bought because it had fallen.</p><p>The buyer can use the option before it expires. That is rare, and most often just before a dividend.</p></div>
      <div><h4>How selling every month did, a year (largest drop)</h4><div class="pr-scroll"><table class="ev-table pl-tests"><thead><tr><th></th><th>Just holding</th><th>Call 5% above</th><th>Call 10% above</th><th>Put 5% below</th></tr></thead><tbody>${TESTS.map((r) => `<tr>${r.map((x) => `<td>${x}</td>`).join('')}</tr>`).join('')}</tbody></table></div><p class="muted">Option prices are estimated from how much the stocks moved, and the cash behind the puts earned nothing. The 20 stocks are ones that are still large, which flatters them. A rough guide, not a forecast.</p></div></div>
    <p class="muted ev-foot">Spreads, condors and other combinations aren't here: Binance sells an option only against the shares or the cash for it.</p></section>`;
}
