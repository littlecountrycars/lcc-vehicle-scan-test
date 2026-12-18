# Passing an Auction scan to Dylan's Check-In (design, not built)

Jonathan, Dec 18: when we buy a truck he scanned at the auction, Dylan should get that scan at check-in, so the
lane-day misfire and transmission findings sit next to Dylan's own check-in scan.

Nothing here changes Check-In (`modes/checkin.js`, Dylan's) until Dylan agrees.

## What carries over
From the Auction record, read-only:
- VIN, year/make/model/engine, miles at the auction, date and auction lane #
- Codes (stored, pending, permanent), readiness, distance since codes cleared
- Idle findings, lane-drive findings, the Auction checks list (misfire cause, 6- or 10-speed, rattle and
  harsh-shift answers)
- Never: max bid, sale price, fees, the call (Bid / Caution / Walk away). Those are buying numbers and stay on
  Jonathan's phone.

## How it gets there (proposal)
1. **Share link.** Auction's summary gets a "Send to check-in" button that shares a link to the app with the
   scan packed into the address after `#auctionscan=` (compressed JSON, no prices). Jonathan texts it to Dylan,
   or it goes into the truck's monday.com item by Dylan's own Check-In send. The phone never posts it anywhere.
2. **Check-In picks it up.** Opening that link on Dylan's phone saves it under Recent check-ins as "From the
   auction" and, when Dylan's next scan reads the same VIN, shows "Auction scan from <date>" beside it:
   codes that are new since the auction, codes cleared since the auction (distance-since-cleared went down),
   miles driven since, and the Auction checks list.
3. **Check-In's monday.com note** can include one line: "Auction scan <date>: <misfire cause>; <transmission>".
   Dylan decides whether that line goes in.

## Why a link and not monday.com
Auction never talks to monday.com (repo rule), and most auction scans are trucks we don't buy. A link only
moves the ones we bought, when we bought them.

## Open questions for Dylan
- Link by text, or should Check-In look up the VIN in Jonathan's saved scans when both phones are signed in to
  the same Google account? (No shared storage exists today.)
- Which of the carried-over findings belong in the monday.com update.
