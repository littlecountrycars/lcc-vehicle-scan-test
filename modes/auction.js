/* Auction mode. Owner: Jonathan.
   Appraising vehicles at a physical auction, including ones we may not buy: a few minutes per vehicle,
   a ~300 m lane drive up to about 45 mph, poor signal. Never touches monday.com; appraisals stay on the
   phone until shared. Change wording and defaults here; the scanner itself lives in obd.js. */
(window.LCC_MODES = window.LCC_MODES || {}).auction = {
  id: 'auction',
  label: 'Auction',
  title: 'Auction',
  who: 'Jonathan, buying',
  blurb: 'Appraise at the auction: quick scan, red flags, max bid.',
  record: 'appraisal', records: 'appraisals',

  stockLabel: 'Lane / run #',
  stockPlaceholder: 'Optional',
  stockFromVin: false,
  stockShort: 'lane',
  scanHint: 'Miles fills in from the scan on most vehicles. Key on, engine off is the best start (the next step tests the battery as you start it). If the auction already has it running, scan anyway.',
  quick: true,
  nextBumpsNumber: true,         // Next vehicle adds 1 to a numeric lane/run #

  lane: true,
  driveName: 'Test drive',
  driveIntro: 'No buttons: it records by itself when you roll, and finishes by itself once it has a hard pull from a stop to 40+ mph and has rechecked codes and misfires after it.',

  money: 'bid',
  estimateName: 'Estimated recon',
  estimateHint: 'Likely recon cost to factor into your bid. Prefilled from typical parts + labor for each finding; adjust, remove, or add lines (tires, glass, body, detail).',
  overThousand: 'Over $1,000 in likely recon, or a big-ticket repair. Factor it into your bid or pass.',
  priceLabel: 'Expected sale price',
  pricePlaceholder: 'From SCOUT',
  priceHint: 'In SCOUT, use the <b>expected sale price</b>, not SCOUT’s max bid. SCOUT’s max bid already takes off its own typical recon and gross; this one uses this vehicle’s scan.',
  resultName: 'Max bid',
  feesName: 'Buyer fee + transport',
  minProfit: 2500,               // per Jonathan: $2,500 minimum profit after recon
  fees: 0,
  // Jonathan's buying rules (Part 4). Auction only; Check-In and Trade don't use these.
  // Any of these codes (stored, pending or permanent) is a hard red flag: Walk away.
  // Each pair is a range, first to last code, both included. Add a single code as ['P0xxx', 'P0xxx'].
  walkAwayCodes: [['P0010', 'P0025'], ['P0340', 'P0349'], ['P0365', 'P0369'], ['P0390', 'P0394']],
  walkAwayReason: 'Camshaft code. We don\u2019t buy these.',
  // Taken off the max bid on top of the minimum profit when the VIN decodes as a SuperCab.
  superCabOff: 1500,
  calls: { good: 'Bid', watch: 'Caution', problem: 'Walk away' },
  scout: true,

  // Big status bar at the bottom of the screen for each step (key on, start it, idling, ready for the test drive)
  stages: true,
  // One phone screen per step (Jonathan, Dec 19: "way too long, lots of scrolling"): the call and sale price on top,
  // codes, readings, recon lines, notes and the bid math fold behind taps. Set false for the long layout.
  compact: true,
  // The idle check starts by itself once the engine runs in park, and the test drive once the truck rolls; the drive
  // ends by itself when it stops (Jonathan, Dec 19: 20-30 trucks in a short time). The buttons stay for reruns.
  autoSteps: true,
  // No parts-store links (AutoZone, Advance, Snap-on): those are for Check-In, where Dylan orders parts
  partsLinks: false,
  // Dec 27 overnight build (Jonathan asked for it; his review list is in the pull request):
  // a stored module code that "may be old" (ABS, body, etc. not active now) adds no recon line, so it doesn't lower
  // the max bid; active codes and airbag faults still do. Check-In keeps every line for Dylan.
  oldModuleCodesInRecon: false,
  feesReminder: true,     // say so in the call card while buyer fee + transport is $0 in Settings
  readOut: true,          // speaker button: reads the call, top reasons and max bid aloud (earbuds), and each step
  runSheetPhoto: true,    // camera button: a photo of the run sheet kept with the appraisal on the phone
  laneList: true,         // Recents: today only, sort by best call or lane #, compare two side by side
  outcomes: true,         // Bought it / Passed buttons under the max bid (what you paid is optional); shows in Recents
  handoff: false,         // 'Send this scan to Check-In' on a bought truck (docs/auction-to-checkin.md); off until Dylan answers its two questions
  nextFromBar: true,     // after Done, the bottom status bar is a big Next truck button (thumb reach, gloves)
  // Dec 28 truck test (Jonathan: "I'm going to get in, plug it in, start the car, and drive"):
  autoConnect: true,      // opens and finds the scanner the phone already allowed, and again after a drop (classic Bluetooth)
  // No call ("Bid") until the truck has had a hard pull under load: misfires and bad shifts show then, not at idle.
  // Serious findings still show at once. Hard pull = from under hardFromMph to hardToMph within hardSecs.
  holdCall: true, hardFromMph: 8, hardToMph: 40, hardSecs: 20,
  driveSettleSecs: 25,    // the drive is judged once it's been stopped this long (pauses at the track are shorter); rolling again carries on
  codesInCall: true,      // codes sit in the call card ("Codes on this truck"); the Health verdict box is left out
  airbagIsNote: true,     // an airbag code is noted beside the codes, never a red flag or a recon line ("we generally sell around those")
  auctionList: true,      // before a sale: retail and the auction's buy fee scale for the trucks picked, sealed for this phone (modes/auction-list.js)
  // Engine codes: list only the ones turning on the check engine light (Jonathan, Dec 18: "I don't really want to
  // know about codes that are stored but won't throw a check engine light"). Others are only counted in one line.
  // Walk away rules (camshaft, transmission codes) still look at every code. Set false to list them all again.
  engineCodesMilOnly: true,
  // Codes at the very top of the call card, before the call (Jonathan, Dec 30: "i need to see code info on the top of
  // the screen... it told me it saw camshaft codes, but i want visual proof"): every code read, as the truck sent it,
  // with what it means, stored/pending/permanent, which computer sent it, and one tap for the raw reply and read time.
  // Background codes (light off) still show there, marked as not changing the call, so a red flag is never unproven.
  codesOnTop: true,
  // Recent scans: a closed dropdown with the latest two (Jan 1)
  recentFold: true,
  // Drive result in plain words, only problems listed, "Shifts" and "No new codes" ticked; length and time stored, not shown
  quietDrive: true,
  // Deep checks (modes/deep-checks.js): misfire cause, 6- or 10-speed, timing chain, 10-speed shifts.
  deepChecks: true,
  checksName: 'Auction checks',
  // Engines where a suspected dead cylinder is Walk away (Jonathan: "I'll never buy a 5.0 with a known or
  // suspected bad cylinder"). On other engines it's Caution with a compression test.
  deadCylinderWalkAway: ['5.0'],
  // A cylinder misfiring on at least this share of its firings at idle AND under load counts as steady
  // (a dead cylinder, or a completely dead coil). 0.10 = 1 firing in 10.
  steadyMisfireShare: 0.10,
  // Start-up rattle on a 3.5 or 2.7 EcoBoost or a 5.0 (cam phasers / timing chain): 'soft' = Caution, 'hard' = Walk away
  rattleFlag: 'soft',
  // The 6- or 10-speed callout shows only where it can be either (2017 F-150s, 2018-2020 3.3 V6), or where the test drive disagrees with the VIN.

  destination: 'phone',
  keepDays: 8,                   // the same unit can show up at next week's auction
  keepOptions: [1, 8, 30]
};
