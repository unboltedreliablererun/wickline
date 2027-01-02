// The Screener's "Big themes" (screener.js): news that reaches several industries, and which stocks it helps or hurts.
//   themes   the known ones (AI data centers, war, oil…), with a hand-made list of who is in them, which can be out of date;
//            how closely a stock really moves with one is measured (lib/market-themes.mjs)
//   shocks   days on which several industries moved far more than usual, found from the prices alone: also for what nobody has listed
//   jumps    single stocks that moved far more than usual in a day
// No browser-only imports: the server and the unit test load this module too.

export const LINKED = 40; // a link (−100…100) from here on counts as moving with a theme, and from −40 down as moving against it

const A = (text) => Object.fromEntries(text.split('; ').map((x) => { const k = x.indexOf(' '); return [x.slice(0, k), x.slice(k + 1)]; }));
const AIRLINES = 'DAL Airline; UAL Airline; AAL Airline; LUV Airline; ALK Airline', CRUISES = 'CCL Cruises; RCL Cruises; NCLH Cruises';

/**
 * leaders: stocks whose moves stand for the theme. words: headlines that are about it. parts: in the order the effect spreads;
 * hurt: it usually suffers; tech: the headlines' own names, hidden at first; plain: single stocks of such a part that aren't.
 */
export const THEMES = Object.freeze([
  { id: 'ai', label: 'AI data centers', leaders: ['NVDA', 'AVGO', 'AMD', 'TSM', 'MU'], about: 'Money spent on AI reaches the makers of power, cooling, cables and buildings',
    words: /\b(data cent(?:er|re)s?|artificial intelligence|AI[- ](?:demand|boom|power|build|spending|infrastructure|orders?|data|factor)|power demand|electricity demand|hyperscalers?)\b/,
    parts: [
      { id: 'buyers', label: 'Who pays', tech: true, why: 'They build the data centers: when they spend less, everything below feels it', stocks: { MSFT: 'Cloud, builds data centers', GOOGL: 'Cloud, builds data centers', AMZN: 'Cloud, builds data centers', META: 'Builds its own data centers', ORCL: 'Cloud, rents out AI computing' } },
      { id: 'chips', label: 'Chips', tech: true, why: 'The largest part of the cost of an AI data center', stocks: { NVDA: 'AI chips', AVGO: 'Custom AI chips and network chips', AMD: 'AI chips', TSM: 'Makes the chips for the others', MU: 'Memory for AI chips', MRVL: 'Custom and network chips', ARM: 'Designs processors', INTC: 'Processors, makes chips' } },
      { id: 'tools', label: 'Chip machines', tech: true, why: 'Chip factories have to buy these first', stocks: { ASML: 'Lithography machines', AMAT: 'Chip-making machines', LRCX: 'Etching machines, much used for memory', KLAC: 'Checks chips for faults', TER: 'Tests finished chips' } },
      { id: 'network', label: 'Networks and glass', tech: true, plain: ['GLW', 'APH'], why: 'Thousands of chips have to work as one', stocks: { ANET: 'Network switches', CSCO: 'Network equipment', CIEN: 'Optical networks', COHR: 'Lasers and optical parts', LITE: 'Lasers and optical parts', GLW: 'Glass fiber cables between the servers', APH: 'Plugs and cables' } },
      { id: 'servers', label: 'Servers and storage', tech: true, why: 'The boxes the chips go into, and the disks', stocks: { DELL: 'AI servers', SMCI: 'AI servers', HPE: 'Servers', WDC: 'Hard disks', STX: 'Hard disks', NTAP: 'Storage' } },
      { id: 'inside', label: 'Cooling and wiring', why: 'AI chips run hot and need a lot of current', stocks: { VRT: 'Cooling and power systems for data centers', ETN: 'Switchgear and power distribution', NVT: 'Enclosures and liquid cooling', MOD: 'Data center cooling', TT: 'Large cooling systems', JCI: 'Cooling and building controls', CARR: 'Cooling systems', HUBB: 'Electrical parts for the grid' } },
      { id: 'generators', label: 'Generators and turbines', why: 'The grid is often too slow, so data centers make power themselves', stocks: { CAT: 'Generators and gas turbines for data centers', CMI: 'Backup generators', GEV: 'Gas turbines and grid equipment', GNRC: 'Backup generators', BE: 'Fuel cells that make power on site', BKR: 'Gas turbines and compressors' } },
      { id: 'power', label: 'Electricity', why: 'A large data center uses as much as a city', stocks: { CEG: 'Nuclear power plants', VST: 'Gas and nuclear power plants', TLN: 'Nuclear power sold to data centers', NRG: 'Power plants', NEE: 'Wind, solar and grid', D: 'Supplies Virginia, where most data centers are', SO: 'Supplies the southeast of the US', AEP: 'Long power lines', ETR: 'Supplies Louisiana and its neighbors' } },
      { id: 'fuel', label: 'Gas and uranium', why: 'What those plants and turbines burn', stocks: { WMB: 'Gas pipelines', KMI: 'Gas pipelines', ET: 'Gas pipelines', EQT: 'Produces natural gas', CCJ: 'Uranium', LEU: 'Enriches uranium', BWXT: 'Parts and fuel for reactors' } },
      { id: 'build', label: 'Builders', why: 'Electricians, builders and the machines they rent', stocks: { PWR: 'Builds power lines', EME: 'Electrical and mechanical work in data centers', FIX: 'Cooling and electrical work in data centers', MTZ: 'Power lines and pipelines', IESC: 'Electrical work in data centers', STRL: 'Prepares the sites', PRIM: 'Power and gas construction', DY: 'Lays fiber cables', URI: 'Rents out building machines' } },
      { id: 'materials', label: 'Copper, steel and stone', why: 'Every building and cable starts here', stocks: { FCX: 'Copper', SCCO: 'Copper', TECK: 'Copper', NUE: 'Steel', VMC: 'Gravel and asphalt', MLM: 'Gravel and cement', ECL: 'Water treatment for cooling', XYL: 'Pumps and water technology' } },
      { id: 'sites', label: 'Sites for rent', why: 'Ready places with power, which are scarce', stocks: { EQIX: 'Rents out data centers', DLR: 'Rents out data centers', IRM: 'Storage company that builds data centers', IREN: 'Bitcoin miner that rents out AI computing', CORZ: 'Bitcoin miner that hosts AI servers', APLD: 'Builds data centers for AI', CIFR: 'Bitcoin miner that hosts AI servers' } },
    ] },
  { id: 'war', label: 'War and defense', leaders: ['LMT', 'RTX', 'NOC', 'GD', 'LHX'], about: 'Governments order weapons, oil and gold get dearer, and people travel less',
    words: /\b(war|missiles?|air ?strikes?|pentagon|defen[sc]e (?:contract|spending|budget|department|stocks?)|military|drones?|nato|ceasefire|army|navy|troops)\b/i,
    parts: [
      { id: 'weapons', label: 'Weapons', why: 'The first to get orders, though delivery takes years', stocks: A('LMT Fighter jets and missiles; RTX Missiles and air defense; NOC Bombers and missiles; GD Tanks and submarines; LHX Radios and rocket engines; HII Warships; KTOS Drones and rocket engines; AVAV Small drones; ESLT Israeli defense electronics') },
      { id: 'parts', label: 'Parts suppliers', why: 'They sell to all the weapon makers', stocks: A('HWM Metal parts for jet engines; TDG Aircraft parts; HEI Aircraft parts and electronics; CW Pumps and electronics for ships and jets; WWD Engine controls; BWXT Reactors for submarines; MRCY Military computers; ATI Titanium and special metals; CRS Special metals') },
      { id: 'intel', label: 'Software and security', why: 'Armies buy data tools, and cyber attacks rise', stocks: A('PLTR Data software for armies; LDOS Government technology; BAH Government consulting; CACI Government technology; CRWD Cyber security; PANW Cyber security; FTNT Cyber security; ZS Cyber security') },
      { id: 'oil', label: 'Oil and gas', why: 'Fear about supply lifts the price, above all with war near the Persian Gulf', stocks: A('XOM Oil and gas; CVX Oil and gas; COP Oil and gas producer; OXY Oil producer; EOG Oil producer; SLB Oilfield services; LNG Ships liquefied gas') },
      { id: 'tankers', label: 'Tankers', why: 'Longer routes around a war zone make ships scarce', stocks: A('FRO Oil tankers; DHT Oil tankers; INSW Oil tankers; STNG Fuel tankers; TNK Oil tankers') },
      { id: 'gold', label: 'Gold miners', why: 'Gold is where frightened money goes', stocks: A('NEM Gold; AEM Gold; KGC Gold; WPM Buys gold and silver from miners') },
      { id: 'food', label: 'Fertilizer and grain', why: 'Gas is needed for fertilizer, and war can stop grain exports', stocks: A('CF Nitrogen fertilizer; NTR Potash and fertilizer; MOS Phosphate and potash; ADM Trades grain; BG Trades grain') },
      { id: 'travel', label: 'Travel', hurt: true, why: 'Fuel gets dearer, and people stay at home', stocks: A(`${AIRLINES}; ${CRUISES}; BKNG Travel bookings; ABNB Travel bookings; MAR Hotels`) },
    ] },
  { id: 'oil', label: 'Oil price', leaders: ['XOM', 'CVX', 'COP', 'EOG', 'OXY'], about: 'A higher oil price helps those who pump it and costs those who burn it. When oil falls it is the other way round',
    words: /\b(oil|crude|opec\+?|barrels?|strait of hormuz|refiner(?:y|ies)|drilling|natural gas|lng)\b/i,
    parts: [
      { id: 'producers', label: 'Producers', why: 'Every dollar on the price is profit', stocks: A('XOM Oil and gas; CVX Oil and gas; COP Oil and gas producer; EOG Oil producer; OXY Oil producer; FANG Oil producer in Texas; DVN Oil producer; APA Oil producer; CTRA Gas and oil producer') },
      { id: 'services', label: 'Oilfield services', why: 'Producers drill more, a few months later', stocks: A('SLB Oilfield services; HAL Oilfield services; BKR Oilfield services and turbines; NOV Drilling equipment; RIG Rents out drilling ships; FTI Undersea equipment; TS Steel pipes for wells') },
      { id: 'refiners', label: 'Refiners', why: 'They live from the gap between crude and fuel, so they can go either way', stocks: A('VLO Refinery; MPC Refinery; PSX Refinery; DINO Refinery') },
      { id: 'instead', label: 'Instead of oil', why: 'Dear oil makes other energy look better', stocks: A('FSLR Solar panels; ENPH Solar equipment; NXT Solar trackers; TSLA Electric cars; BTU Coal; CCJ Uranium') },
      { id: 'burners', label: 'Fuel buyers', hurt: true, why: 'Fuel is one of their largest costs', stocks: A(`${AIRLINES}; ${CRUISES}; FDX Parcels; UPS Parcels; ODFL Trucks`) },
      { id: 'chemicals', label: 'Chemicals', hurt: true, why: 'They make plastics and paint from oil and gas', stocks: A('DOW Plastics; LYB Plastics; SHW Paint; PPG Paint') },
    ] },
  { id: 'virus', label: 'Vaccines and outbreaks', leaders: ['MRNA', 'BNTX', 'NVAX', 'VIR'], about: 'A trial result or an outbreak lifts the vaccine makers first, then tests and suppliers',
    words: /\b(vaccines?|outbreak|pandemic|virus|bird flu|h5n1|covid|measles|mrna|epidemic)\b/i,
    parts: [
      { id: 'vaccines', label: 'Vaccines', why: 'Their prices jump on a single trial result, in both directions', stocks: A('MRNA mRNA vaccines and cancer treatments; BNTX mRNA vaccines and cancer treatments; NVAX Vaccines; VIR Treatments for infections; PFE Vaccines and medicines; GSK Vaccines; SNY Vaccines; MRK Vaccines and cancer medicine') },
      { id: 'tests', label: 'Tests', why: 'The first thing everyone needs', stocks: A('ABT Quick tests; QDEL Quick tests; LH Test laboratories; DGX Test laboratories; TMO Laboratory supplies; DHR Laboratory supplies') },
      { id: 'supply', label: 'Needles and trials', why: 'Needed whichever vaccine wins', stocks: A('WST Stoppers and parts for syringes; STVN Glass vials; BDX Syringes; IQV Runs drug trials; ICLR Runs drug trials; CRL Tests drugs before the trials') },
      { id: 'home', label: 'Staying at home', why: 'Gained while people stayed in during 2020', stocks: A('CLX Cleaning products; ZM Video calls; NFLX Films at home; DASH Food deliveries; PTON Exercise at home') },
      { id: 'travel', label: 'Travel', hurt: true, why: 'Hit first when people stop travelling', stocks: A(`${AIRLINES}; ${CRUISES}; BKNG Travel bookings; MAR Hotels; LVS Casinos`) },
    ] },
  { id: 'weight', label: 'Weight-loss drugs', leaders: ['LLY', 'NVO', 'VKTX'], about: 'If many people take them, some food, device and clinic companies may sell less',
    words: /\b(weight[- ]loss|obesity|glp-1|wegovy|zepbound|ozempic|mounjaro)\b/i,
    parts: [
      { id: 'makers', label: 'Makers', why: 'They sell nearly all of these drugs', stocks: A('LLY Zepbound and Mounjaro; NVO Wegovy and Ozempic') },
      { id: 'next', label: 'Working on one', why: 'A trial result decides, in both directions', stocks: A('VKTX Testing a weight-loss drug; GPCR Testing a weight-loss pill; AMGN Testing a weight-loss drug; PFE Testing weight-loss drugs; ZEAL Testing weight-loss drugs') },
      { id: 'supply', label: 'Suppliers and sellers', why: 'Every dose needs a pen, and someone to sell it', stocks: A('WST Parts for injection pens; TMO Fills injection pens; BDX Syringes; HIMS Sells them online') },
      { id: 'snacks', label: 'Snacks and drinks', hurt: true, why: 'People on these drugs eat less', stocks: A('MDLZ Snacks; HSY Chocolate; PEP Snacks and drinks; GIS Packaged food; KHC Packaged food; MCD Fast food') },
      { id: 'devices', label: 'Devices and clinics', hurt: true, why: 'Investors fear fewer patients', stocks: A('RMD Sleep apnea devices; INSP Sleep apnea implants; DXCM Glucose sensors; PODD Insulin pumps; DVA Dialysis clinics') },
    ] },
  { id: 'tariffs', label: 'Tariffs', leaders: ['NUE', 'STLD', 'CLF'], about: 'Import taxes help those who make the same thing at home and cost those who import',
    words: /\b(tariffs?|trade (?:war|deal|talks)|import (?:tax|dut)\w*|export (?:controls?|curbs?|ban))\b/i,
    parts: [
      { id: 'metal', label: 'US steel and aluminum', why: 'Foreign metal gets dearer, so they can ask more', stocks: A('NUE Steel; STLD Steel; CLF Steel; CMC Steel; AA Aluminum; CENX Aluminum; RS Sells metal') },
      { id: 'clothes', label: 'Clothes and shoes', hurt: true, why: 'Almost all of it is made in Asia', stocks: A('NKE Shoes; LULU Sports clothes; DECK Shoes; ONON Shoes; GAP Clothes; RL Clothes; VFC Clothes') },
      { id: 'shops', label: 'Shops', hurt: true, why: 'They pay the tax or pass it on', stocks: A('BBY Electronics; FIVE Cheap goods; DLTR Cheap goods; TGT Supermarkets; WSM Furniture; RH Furniture; W Furniture; MAT Toys; HAS Toys') },
      { id: 'cars', label: 'Cars', hurt: true, why: 'Parts cross borders several times', stocks: A('GM Cars; F Cars; STLA Cars; TM Cars; APTV Car parts; BWA Car parts') },
    ] },
  { id: 'rates', label: 'Interest rates', leaders: ['DHI', 'LEN', 'PHM', 'TOL'], about: 'Lower rates help whoever depends on loans. When rates rise it is the other way round',
    words: /\b(rate (?:cut|hike)s?|interest rates?|mortgage rates?|federal reserve|the fed|treasury yields?)\b/i,
    parts: [
      { id: 'homes', label: 'Home builders', why: 'Cheaper mortgages bring buyers', stocks: A('DHI Builds homes; LEN Builds homes; PHM Builds homes; TOL Builds expensive homes; NVR Builds homes; KBH Builds homes') },
      { id: 'inside', label: 'Inside the home', why: 'A move brings a new kitchen and roof', stocks: A('HD Building supplies; LOW Building supplies; BLDR Building supplies; MAS Taps and paint; MHK Floors; WHR Home appliances; SHW Paint') },
      { id: 'loans', label: 'Mortgages', why: 'Lower rates mean new loans', stocks: A('RKT Mortgages; UWMC Mortgages; Z Home listings; OPEN Buys and sells homes') },
      { id: 'estate', label: 'Real estate', why: 'They borrow much, and their dividends look better', stocks: A('O Rents out shops; PLD Rents out warehouses; AMT Phone towers; SPG Shopping malls; EQR Rents out apartments') },
      { id: 'cash', label: 'Earn from rates', hurt: true, why: 'They earn interest on their clients\' cash', stocks: A('SCHW Broker; IBKR Broker; PAYX Holds wages before payday; ADP Holds wages before payday') },
    ] },
  { id: 'crypto', label: 'Crypto', leaders: ['COIN', 'MSTR', 'MARA', 'RIOT', 'CLSK'], about: 'Stocks that follow Bitcoin, mostly with larger moves than its own',
    words: /\b(bitcoin|crypto\w*|ethereum|stablecoins?)\b/i,
    parts: [
      { id: 'trade', label: 'Exchanges', why: 'They earn more when more is traded', stocks: A('COIN Crypto exchange; HOOD Broker with crypto; CRCL Issues the stablecoin USDC; GLXY Crypto bank and data centers; BLSH Crypto exchange') },
      { id: 'hold', label: 'Holders', why: 'Own a lot of coins, partly with borrowed money', stocks: A('MSTR Holds Bitcoin; BMNR Holds Ethereum') },
      { id: 'mine', label: 'Miners', why: 'Many now also rent their sites to AI companies', stocks: A('MARA Bitcoin miner; RIOT Bitcoin miner; CLSK Bitcoin miner; HUT Bitcoin miner; CIFR Bitcoin miner, AI sites; IREN Bitcoin miner, AI sites; CORZ Bitcoin miner, AI sites') },
    ] },
  { id: 'gold', label: 'Gold and silver', leaders: ['NEM', 'AEM', 'KGC', 'WPM'], about: 'Rises with fear, falling rates and a weak dollar. Miners move more than the metal',
    words: /\b(gold|silver|bullion|safe[- ]haven)\b/i,
    parts: [
      { id: 'miners', label: 'Gold miners', why: 'Their costs stay, so a higher price is profit', stocks: A('NEM Gold; AEM Gold; B Gold and copper; KGC Gold; GFI Gold; AU Gold; AGI Gold') },
      { id: 'royalty', label: 'Royalties', why: 'They get a share of the metal without running a mine', stocks: A('WPM Gold and silver; FNV Gold; RGLD Gold') },
      { id: 'silver', label: 'Silver', why: 'Also used in solar panels and electronics', stocks: A('PAAS Silver; HL Silver; CDE Silver and gold; AG Silver') },
    ] },
  { id: 'metals', label: 'Rare earths and battery metals', leaders: ['MP', 'USAR', 'UUUU', 'ALB'], about: 'China controls much of the supply, so every limit on exports moves these',
    words: /\b(rare earths?|lithium|critical minerals?|antimony|export (?:controls?|curbs?|ban)|magnets?)\b/i,
    parts: [
      { id: 'rare', label: 'Rare earths', why: 'Needed for magnets in motors, missiles and wind turbines', stocks: A('MP Mines rare earths, makes magnets; USAR Magnets and rare earths; UUUU Uranium and rare earths; CRML Plans a mine in Greenland') },
      { id: 'battery', label: 'Lithium', why: 'For batteries; the price swings widely', stocks: A('ALB Lithium; SQM Lithium; LAC Builds a lithium mine in Nevada; SGML Lithium') },
      { id: 'other', label: 'Other scarce metals', why: 'For weapons and electronics', stocks: A('PPTA Plans a gold and antimony mine; UAMY Antimony; TMC Wants to mine the sea floor; FCX Copper') },
    ] },
  { id: 'quantum', label: 'Quantum computing', leaders: ['IONQ', 'RGTI', 'QBTS', 'QUBT'], about: 'Young companies with little revenue: news moves them wildly in both directions',
    words: /\b(quantum|qubits?)\b/i,
    parts: [
      { id: 'pure', label: 'Only quantum', why: 'Most of their value is hope', stocks: A('IONQ Quantum computers; RGTI Quantum computers; QBTS Quantum computers; QUBT Quantum and optical chips') },
      { id: 'large', label: 'Large companies', why: 'Quantum is a small part of them', stocks: A('IBM Quantum computers; GOOGL Quantum chips; HON Owns much of Quantinuum') },
    ] },
  { id: 'space', label: 'Space', leaders: ['RKLB', 'ASTS', 'LUNR', 'PL'], about: 'Rockets and satellites, for armies as well as phones',
    words: /\b(rockets?|satellites?|spacex|nasa|lunar|moon|orbit|starship|golden dome)\b/i,
    parts: [
      { id: 'launch', label: 'Rockets', why: 'They bring the others up', stocks: A('RKLB Rockets and satellites; FLY Rockets and moon landers; LUNR Moon landers') },
      { id: 'satellites', label: 'Satellites', why: 'Internet, phone and pictures from above', stocks: A('ASTS Phone signal from satellites; PL Pictures of the earth; VSAT Satellite internet; IRDM Satellite phones; GSAT Satellite phones; SATS Satellites and radio licenses') },
      { id: 'large', label: 'Large companies', why: 'Space is a part of their business', stocks: A('LMT Spacecraft and missiles; NOC Rocket engines and satellites; BA Rockets and aircraft') },
    ] },
]);

const AT = new Map(THEMES.map((t) => [t.id, new Map(t.parts.flatMap((p) => Object.entries(p.stocks).map(([s, does]) => [s, { part: p.id, label: p.label, does, hurt: !!p.hurt, tech: !!p.tech && !p.plain?.includes(s) }])))]));

/** A stock's place in a theme: { part, label, does, hurt, tech }, or null. One that isn't listed but moves with or against the leaders gets part 'with' or 'against'. */
export function placeIn(theme, r, link = null) {
  const own = AT.get(theme.id).get(r.s);
  if (own) return own;
  if (link == null || Math.abs(link) < LINKED) return null;
  const up = link > 0;
  return { part: up ? 'with' : 'against', label: up ? 'Moves with it' : 'Moves against it', does: 'Not in the list', hurt: !up, tech: theme.id === 'ai' && /technology/i.test(r.sec || '') };
}

/**
 * Where its price stands, best first: [id, label, tone, what it means]. median: the middle stock's year, %.
 */
export const STANDS = Object.freeze({
  lead: ['Leading', 'up', 'Ahead of most stocks over a year, and above its 50- and 200-day averages'],
  turn: ['Turning up', 'up', 'At least 20% under its high of the year, but above its 50-day average again'],
  quiet: ['Not moved yet', 'info', 'Behind most stocks over a year without a large fall'],
  even: ['In between', 'info', 'Neither leading nor fallen'],
  cool: ['Cooling off', 'down', '20% or more under its high of the year, and under its 50-day average'],
  fall: ['Fallen', 'down', '30% or more under its high of the year, and under its 50-day average'],
});
export function standOf(r, { median = 0, top = 25 } = {}) {
  if (r.h52 == null || r.y1 == null) return null;
  if (r.h52 <= -20) return r.d50 > 0 ? 'turn' : r.h52 <= -30 ? 'fall' : 'cool';
  return r.y1 >= top && r.d50 > 0 && r.d200 > 0 ? 'lead' : r.y1 < median ? 'quiet' : 'even';
}
/** What those need to know of the whole market: its middle stock's year, and where its best fifth begins. */
export function yearOf(rows) {
  const y = rows.map((r) => r.y1).filter(Number.isFinite).sort((a, b) => a - b);
  return y.length < 20 ? {} : { median: y[y.length >> 1], top: y[Math.floor(y.length * 0.8)] };
}


/** The choices, what moves now first (or order: 'best' or 'worst' month, 'name'): [{ id, kind: 'shock' | 'jumps' | 'theme', ... }]. data: /api/screener/themes, or null while it loads. */
export function viewsOf(data, order = '') {
  const themes = THEMES.map((t) => ({ id: t.id, kind: 'theme', theme: t, label: t.label, pulse: data?.themes?.[t.id]?.pulse || null }));
  const size = (v) => Math.abs(v.pulse?.times ?? 0), month = (v, none) => v.pulse?.month ?? none;
  const by = { best: (a, b) => month(b, -1e9) - month(a, -1e9), worst: (a, b) => month(a, 1e9) - month(b, 1e9), name: (a, b) => a.label.localeCompare(b.label) }[order] || ((a, b) => size(b) - size(a));
  return [
    ...(data?.shocks || []).map((x) => ({ id: `day-${x.d}`, kind: 'shock', shock: x })),
    { id: 'jumps', kind: 'jumps', label: 'Single-stock jumps' },
    ...themes.sort(by),
  ];
}
export const ACTIVE = 1.5; // a theme whose leaders' month is this many times its usual size is moving now

/** The jumps of a market now: the server's, and those of today's live prices (its closes can be some hours old). */
export function jumpsNow(data, rows, today = new Date().toISOString().slice(0, 10)) {
  const live = rows.filter((r) => r.m >= 2e9 && Math.abs(r.c) >= 10).map((r) => ({ s: r.s, d: today, pct: r.c, since: 0, peers: null })), known = data?.jumps || [];
  // The same move under its real day (before the next open, a quote still shows the last session's).
  return [...live.filter((x) => !known.some((k) => k.s === x.s && Date.parse(today) - Date.parse(k.d) <= 4 * 86400000)), ...known];
}

/** Gives every row its place in a view (r.place, null when it has none) and the figures its columns show. */
export function placeAll(rows, view, data, today) {
  const links = view.kind === 'theme' ? data?.themes?.[view.id]?.links || {} : {}, groups = new Map((view.shock?.groups || []).map((x) => [x.g, x])), jumps = view.kind === 'jumps' ? new Map(jumpsNow(data, rows, today).map((x) => [x.s, x])) : null;
  for (const r of rows) {
    r.link = links[r.s] ?? null;
    r.place = null;
    r.day = r.after = r.jd = r.peers = null;
    if (view.kind === 'theme') r.place = placeIn(view.theme, r, r.link);
    else if (view.kind === 'shock') {
      const x = view.shock.stocks[r.s], g = groups.get(r.ind);
      if (!x) continue;
      [r.day, r.after] = x;
      r.place = g ? { part: g.g, label: g.g, does: r.sec, hurt: !g.up } : { part: 'others', label: 'Other industries', does: r.ind || r.sec || '', hurt: x[0] < 0 };
    } else {
      const x = jumps.get(r.s);
      if (!x) continue;
      [r.day, r.after, r.jd, r.peers] = [x.pct, x.since, x.d, x.peers];
      r.place = { part: x.pct > 0 ? 'up' : 'down', label: r.ind || r.sec || '', does: r.sec || '', hurt: x.pct < 0 };
    }
  }
}

/** Whether a placed row passes the tab's own filters: { effect: 'up' | 'down', from: 'list' | 'found', stand, strong, q }. */
export function fitsTheme(r, view, { effect = '', from = '', stand = '', strong = false, q = '' } = {}) {
  const theme = view.kind === 'theme', text = q.trim().toLowerCase();
  return (!effect || r.place.hurt === (effect === 'down'))
    && (!theme || !from || (from === 'found') === ['with', 'against'].includes(r.place.part))
    && (!theme || !strong || Math.abs(r.link ?? 0) >= LINKED)
    && (view.kind === 'jumps' || !stand || r.stand === stand)
    && (!text || r.s.toLowerCase().startsWith(text) || (r.n || '').toLowerCase().includes(text));
}
/** The filters that need headlines, which come in one after the other: { told, why }. */
export const heardOf = (r, view, { told = false, why = '' } = {}) => (view.kind !== 'theme' || !told || r.demand > 0) && (view.kind !== 'jumps' || !why || r.why === why);

/** The parts of a view, in order, from placed rows: [{ id, label, why, hurt, n, figures: [[name, %]] }]. */
export function partsOf(rows, view) {
  const by = new Map();
  for (const r of rows) if (r.place) by.set(r.place.part, [...(by.get(r.place.part) || []), r]);
  const mid = (l, k) => { const v = l.map((r) => r[k]).filter(Number.isFinite).sort((a, b) => a - b); return v.length ? (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2 : null; };
  const list = view.kind === 'theme'
    ? [...view.theme.parts, { id: 'with', label: 'Moves with it', why: 'Not in the list, but their prices moved with the leaders over the last six months' }, { id: 'against', label: 'Moves against it', hurt: true, why: 'Not in the list, but their prices moved the other way over the last six months' }]
    : view.kind === 'shock'
      ? [...view.shock.groups.map((x) => ({ id: x.g, label: x.g, hurt: !x.up, why: `Its middle stock ended ${Math.abs(x.pct)}% ${x.up ? 'ahead of' : 'behind'} the market that day` })), { id: 'others', label: 'Other industries', why: 'Single stocks that moved just as unusually that day, while their industry did not' }]
      : [{ id: 'up', label: 'Jumped', why: 'Rose 10% or more in a day, and at least 5 times their usual move' }, { id: 'down', label: 'Dropped', hurt: true, why: 'Fell 10% or more in a day, and at least 5 times their usual move' }];
  const keys = view.kind === 'theme' ? [['1 month', 'r1m'], ['1 year', 'y1']] : [['That day', 'day'], ['Since', 'after']];
  return list.map((p) => { const l = by.get(p.id) || []; return { id: p.id, label: p.label, why: p.why, hurt: !!p.hurt, n: l.length, figures: keys.map(([name, k]) => [name, mid(l, k)]) }; }).filter((p) => p.n);
}

/** Headlines about a theme. */
export const themeNews = (stories, theme) => (stories || []).filter((s) => theme.words.test(s.title)).sort((a, b) => b.t - a.t);
