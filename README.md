# Door to Door

Plans a trip between any two street addresses, chains the cabs, transit, trains and flights it needs, and opens the right site to book each one.

**Stack:** TypeScript throughout. Node and Express for the API, React and Vite for the web app, Vitest for tests. One language lets both sides share the itinerary types in `shared/types.ts`.

## What is real

| | Normally | When live fares are missing or switched off |
| --- | --- | --- |
| Airlines and flight numbers | Live from Kiwi.com | Real airlines, with most flight numbers on well-tracked routes |
| Flight times | Live | The usual departure time where one was recorded, assumed elsewhere |
| Aircraft | The type that usually flew that flight in the same season of 2026, for about two thirds of the live flights tried | The same, for 88% of recorded flights |
| Flight prices | Live, some airlines missing | Estimate |
| Taxi prices | Published rates in 12 cities, estimates elsewhere | Same |
| Transit prices | Published fares in New York, Dallas, London, Paris, Bengaluru and Chennai, estimates elsewhere | Same |
| Train prices and times | Real operators, estimated fares and times | Same |
| Exchange rates | Live, updated daily | Saved rates |
| Bookings | You book on each provider's own site and mark it in the app | Same |

Every fare in the app is marked **Live price**, **Published rate** or **Estimate**, and its details say how it was worked out. Addresses, airports, coastlines and time zones are real. Road distances and transit coverage are estimates.

## Run it

You need Node 22.13 or later. An older 22 runs without accounts.

```sh
npm install
npm run dev        # open http://localhost:5173
```

For a single production-style server: `npm run build && npm start`, then open http://localhost:3001.

```sh
npm test           # all tests
npm run typecheck
```

There is nothing to configure. To put it on a public server, see [Before real use](#before-real-use).

### Where flights come from

`FLIGHT_PROVIDER` in `.env` chooses the source. The app falls back to `mock`, and says so, when a live source has no answer.

| Setting | Source | Key | Limits |
| --- | --- | --- | --- |
| `kiwi` (default) | [Kiwi.com's public search server](https://www.kiwi.com/en/pages/mcp/) | None | At most 15 flights per search. Leaves out some airlines, often British Airways, United and American. Some searches fail for a moment, so each is tried up to six times, four at once |
| `google` | Google Flights through SerpApi, instead of Kiwi.com | `SERPAPI_API_KEY` | [Free plan](https://serpapi.com/pricing) of 250 searches a month. Tested against sample answers only |
| `mock` | Open timetable data in this repository, with estimated prices | None | Works offline |

With `google`, a one-way trip uses one search, sometimes two.

### Comparing with the airline's own price

Each flight shows the price it was found at beside the airline's own, with the difference (`booking/sellers.ts`). The total follows the site you choose to book on. No airline offers its fares to every app, and airline websites block programs that read them, so there are three ways to get the airline's price:

- **By hand, the default.** Open the airline's site from the flight, then enter the price you see. Until then it says "Not checked".
- **By itself, with `DUFFEL_ACCESS_TOKEN`.** Airlines sell their own fares through [Duffel](https://duffel.com), so this is the closest to the airline's price, with its bags, refund and change rules (`providers/live/duffelPrices.ts`). One search covers every flight on the route that day. It needs a live token, for which Duffel checks who you are, and [searches cost money](https://duffel.com/pricing) when few lead to orders. The app refuses the made-up prices of a test token. Tested only against answers shaped like Duffel's documentation.
- **By itself, with `SERPAPI_API_KEY`.** The app reads the airline's entry in Google Flights' [booking options](https://serpapi.com/google-flights-booking-options) for exactly those flight numbers and dates (`providers/live/airlinePrices.ts`). It uses one search per flight on offer, so up to three each way. The [free plan](https://serpapi.com/pricing) of 250 a month covers about 80 one-way trips. This was tested only against answers shaped like SerpApi's documentation. With both keys, Duffel is asked first.

Both prices are for everyone travelling, in economy, in the same currency where possible. Bags and fare rules can differ, so the app shows what each source says about them. A trip on airlines that do not sell each other's flights has no single airline price, and the app says so.

**Before you make the app public or charge for it, ask Kiwi.com.** It offers this server for AI assistants, publishes no rate limits or promise that it will stay up, and its [terms](https://www.kiwi.com/en/pages/content/terms/) reserve commercial use of its website and database.

### Other settings

To change settings, copy `.env.example` to `.env`.

Address suggestions appear as you type, from two places:

- **Cities, towns and airports** come from a list inside the app, so they are instant and work offline. It has 49,000 places with 5,000 people or more.
- **Streets and buildings** come from [Photon](https://github.com/komoot/photon), an open-source search over OpenStreetMap. The app asks it only when the built-in list has fewer than three matches. Its public server is for occasional use, so run your own and set `PHOTON_URL` before you have many users. `STREET_SUGGESTIONS=off` stops these requests.

The last suggestion, **Search all addresses**, asks OpenStreetMap's Nominatim, whose terms allow a search on request but not one per keystroke. If Photon is down, the other two still work. To use only built-in sample streets, set `GEOCODER=sample` and try "downing".

To see the booking agent work, set `BOOKING_MODE=simulate`. To see it fail, plan a trip, choose a segment under **Test a failed booking**, and book. The agent cancels what it had booked and offers a new plan.

## How a trip is built

1. `planner/tripPlanner.ts` checks the dates against the clock where the trip starts, and builds one journey per direction.
2. `planner/legs.ts` finds out which modes serve the leg, asks the rules module to rank them, and uses the first with a departure that fits.
3. For a train or flight it adds a leg at each end, chosen by the same rules. The first one leaves as late as still makes check-in.

A bare city name, such as "Dallas", stands for its airport, so the trip starts or ends there with no cab or transit. A street address, a landmark or a map point gets the ride. For cities with several airports the app compares up to three within 70 km, and each flight shows which it uses. A town with no airport that close uses the nearest one that suits, with a notice. If the airports nearby lead nowhere, busier ones up to 350 km away are tried. Naming an airport, such as "JFK" or "Gatwick Airport", uses that airport alone. Trips from or to a city name of 200 to 500 km take a direct flight if there is one, else a train from station to station. Shorter ones use the table below. The time allowed at the airport still counts, so **Leave after 08:00** means you are at the airport at 08:00.

If no mode works, the error says why each one was ruled out.

Each flight comes with two or three to choose from (`planner/flightChoice.ts`): the cheapest, the fastest, one on a single airline, which can be booked on that airline's own site, and the one with the fewest stops if there is room. All leave on the same day. A flight that wins twice is shown once with both labels, and spare places go to the best flight overall and to flights at other times. The one selected first has the best mix of fare, arrival time, stops and distance to the airports. **Choose** rebuilds the cabs or transit at each end, the waits and the total. On a round trip, a flight that would land too late for the return is left out.

The rules prefer transit for most local hops, so each transit segment also carries a cab for the same hop, up to the cab distance limit. Where the rules pick a cab, the segment says why if transit was not possible, and carries transit when any runs later or nearby, such as the first train of the morning. **Switch to cab** or **Switch to transit** swaps it in and works out the times, waits and total again (`planner/journeys.ts`). Either one gets there in time for the same train or flight, so nothing else moves. A plan made again after a failed booking keeps the switch.

### Picking flights, step by step

After a search, the app goes through one list per journey and then the whole trip: departing flight, returning flight (or trip 1, 2, 3), whole trip (`web/src/FlightResults.tsx`, `Stage` in `web/src/App.tsx`). Trips by train or road go straight to the whole trip.

- **The list** has every flight found for that day, up to 80 (`listFlights` in `planner/flightChoice.ts`). Kiwi.com answers with at most 15 per search, so this is not every flight on sale. Filters show how many flights each answer leaves and the lowest price (`shared/flightFilter.ts`). An estimate never sorts ahead of a live price by price.
- **One flight** opens in a panel with its details and its price with more bags (`POST /api/itineraries/:id/flight-details`). Each bag price is one more Kiwi.com search. Seat, change and refund rules are not known, and the panel says so.
- **Select** plans the rides around that flight (`POST /api/itineraries/:id/pick`). A pick that clashes with the next journey is refused, or the rest is planned again where it can be.
- **Cabins** are asked from the flight source. Estimated fares in the higher cabins are a rough guess.
- **Multi-city** takes up to four trips. It has no Be there by, 7-day prices or stay on the way.

### Tracked prices

**Track this price** keeps the lowest live price of a trip in the account, for up to five trips (`server/src/account/watches.ts`). Prices older than six hours are looked up when the owner opens My trips. With `CRON_SECRET` set on Vercel, `/api/cron/prices` also runs once a day. An email goes out when the price is 5% or more below the last one told, only through a real mail server and only to a confirmed address.

### Be there by

Choose **Be there by** instead of **Leave after** to give the time you must be at the destination, in its local time. The planner works back from it: the last ride from the airport, the last landing that makes that ride, then flights from the last possible day backwards (`searchBack` in `planner/legs.ts`). The plan opens with the time to leave home. Trips by train or flight aim to be 30 minutes early (`deadlineCushionMin`). On a round trip, only the way out has a set arrival time. Working back can take a few more live searches than leaving after a time.

### If it runs late

Each journey lists how late every step can run before the next one is lost (`planner/lateChecks.ts`), and marks less than 30 minutes as tight. It compares the plan with usual limits, such as bag drop closing 60 minutes before an international flight. They are `LATE_LIMITS` in `rules/thresholds.ts`. These are gaps in the plan, not a forecast of delays. Below them is the next flight found from the same airport that day or the next, for a traveller who misses theirs, with when it gets to the door and the price of a new ticket.

### What my time is worth (switched off)

This is switched off for now. To bring it back, set `TIME_WORTH_ON` to `true` in `web/src/TripExtras.tsx`. While it is off, flights are ranked at 40 US dollars an hour, and a value saved earlier in the browser is ignored.

When on, the slider above the flights sets what an hour is worth. **Best for you** is the flight whose whole trip, rides and waits included, costs least once its hours are counted at that rate (`web/src/TripExtras.tsx`). Moving it re-ranks the flights on screen. The next plan also uses it to choose which flights to offer, in place of the usual 40 US dollars an hour. The browser remembers it.

### Flight prices over 7 days

Every plan by air shows the lowest flight price on seven days (`web/src/WeekStrip.tsx`, `planner/weekPrices.ts`). One Kiwi.com search covers the week, and days it leaves out are searched one by one. Prices are live, for everyone travelling, on one ticket, for flights the traveller can reach in time. A round trip moves as a whole. A day that did not answer says "Not checked". It is not shown with an arrival time, or with the other flight sources.

### Best day to go

**Compare days** plans the whole trip, rides included, on seven days around yours, and shows each day's best flight, weighing its price against its time (`web/src/BestDay.tsx`, `POST /api/day-checks`). A round trip keeps its length. It runs only when asked, two days at a time, because each day takes two or three live searches each way. A day with an estimated price never beats one with a live price.

### Stay on the way

**Stay on the way** prices one to three nights in up to three cities between the two ends, next to the flight on screen (`planner/stopovers.ts`, `web/src/StopOver.tsx`). It takes the cities where the flights on offer change planes, then big airports close to the straight line. Each stay is two tickets bought separately, both at Kiwi.com's lowest live fare for the day. Hotels are not priced. It takes about six searches, so it runs only when opened. It needs Kiwi.com, and is not offered on trips with an arrival time.

A change of plane long enough to go into town says how much daytime is left there, once passport control, the ride both ways and check-in are taken off (`cityTime` in `planner/stopChecks.ts`). The ride is an estimate at 40 km/h.

### Meet someone there

**Meet someone there** plans a trip for up to four people who start elsewhere, so that they are out of the same airport or station around when the traveller is (`planner/joiner.ts`, `web/src/MeetThere.tsx`). They are ready at most half an hour after, and can be earlier. It weighs their fare against the waiting at 40 US dollars an hour. The panel adds up everyone's cost and the shared cab, and copies one message for the group. Each person is one adult, and only the way out is planned. Nothing about them is saved.

### Travel card

**Print a travel card** turns a journey into large-print steps for someone who rarely flies, with phrases to show to staff and drivers in the languages of the places on the way (`shared/travelCard.ts`, `shared/phrases.ts`, `web/src/TravelCard.tsx`). It covers ten languages. Claude wrote the translations and no native speaker has checked them, which the page says above the card. The name and phone number typed in stay in the browser and are not saved.

### On board and after landing

Each journey with a flight has three short guides, all worked out in the browser (`web/src/FlightGuide.tsx`):

- **Best window** follows the sun and about 60 landmarks along the shortest route (`shared/seatSide.ts`, `shared/landmarks.ts`). The real route and the weather can differ.
- **When you land** gives the light, the body's clock and whether transit still runs (`shared/landing.ts`). Hours are the city's own where `data/tariffs.ts` has them, and otherwise assumed.
- **Jet lag** plans sleep, light and coffee around the flights (`shared/jetLag.ts`). The rates and timings come from CDC's Yellow Book, linked on the page. It leaves out medicines and is not medical advice.

### Race your routes

**Race your routes** plays two ways to make the outbound journey side by side: the flights on offer, and the train or plane that the plan does not use (`planner/rivals.ts`, `shared/race.ts`, `web/src/Race.tsx`). **Save as video** records the canvas in the browser. It shows airports and stations and never a street address.

### How far can I get?

On the first screen, **How far can I get?** takes a start, a budget and a time, and shows every place in reach (`planner/reach.ts`, `web/src/ReachMap.tsx`). It uses the bundled routes, usual times and estimated fares, with at most one change, for one adult one way. No outside source is asked for fares until a place is planned, which uses live ones.

### If the airline is late or cancels

Every flight shows what the rules make the airline pay or refund, before it is booked, and trip day works out what may be due for the delay entered (`data/passengerRights.ts`, `shared/rights.ts`). It knows four sets of rules, checked on 27 December 2026 on the official pages it links to: the EU's (with Iceland, Norway and Switzerland), the UK's, Canada's, and US refunds. Others, such as India's, are not in it, and the app then says that it found none.

- Flights on one ticket count as one trip. Separate tickets are looked at one by one.
- Into the EU or UK from elsewhere, the airline's home country matters. Airlines are listed in that file. One that is missing gives too little, not too much.
- It never says that a claim will succeed, because that depends on the cause.
- [Regulation (EU) 2026/2202](https://eur-lex.europa.eu/eli/reg/2026/2202/oj/eng) changes parts of the EU rules during 2027. It keeps the amounts, the distances and the three hours, but sets a time limit of nine months for claims. Check the file when it starts to apply.

### Changes and borders

Each change of plane is checked for an overnight wait, airlines that do not usually sell each other's flights, and another country's passport control (`planner/stopChecks.ts`). The app never says whether a visa is needed, because that depends on the passport and changes often. It links to the official page for the US, UK, Canada and the Schengen area, and to IATA's Travel Centre elsewhere (`data/borders.ts`, checked on 26 December 2026). No free source gives terminals ahead of time, so it says to check them.

### What the total includes

**Bags** in the form asks Kiwi.com for fares with a cabin bag and up to two checked bags, so the cheapest flight is the cheapest with those bags. An estimated fare, Google Flights fare or typed-in airline price does not include them, and the app says so for the first two. Seat fees have no free source, so the traveller types them in under **Add seat and card fees**, along with their card's fee for foreign currency (`booking/fees.ts`). The card fee applies to every fare that is not in the display currency.

### Trip day

**Open trip day** shows the next step, the time until it, and how much time each connection has left (`shared/tripDay.ts`, `web/src/TripDay.tsx`). The traveller enters a delay or cancellation, and the later steps move. With `AERODATABOX_API_KEY` the app also looks up each flight every 10 minutes from a day before departure, with terminal and gate when known. The [free plan](https://api.market/store/aedbx/aerodatabox) is for personal use and allows about 200 lookups. This was tested only on made-up answers shaped like its published fields. The app runs on your computer, so a phone cannot open this page unless you host the app.

### Save and share

**Add to calendar** saves `trip.ics`, with an event for each part and reminders to check in and to leave (`shared/share.ts`). The pick-up message has the arrival place, time and flight, and no prices or references.

### Accounts

Nobody has to sign in to plan or book. Signing in keeps two lists under **My trips** (`web/src/AccountPage.tsx`):

- **Tickets.** Every trip from the moment you press Book trip, with its references and prices. A saved trip opens only for its own account. **Save to my account** takes in a trip booked before signing in.
- **Searches.** The last 100 trips planned, with what each cost. The same search counts once.

It is email and password (`server/src/account/`). Passwords are hashed with scrypt, the session cookie cannot be read by the page, and only hashes of sessions and codes are stored. Codes have eight digits, last 15 minutes and allow five tries. Accounts live in `data/accounts.db`, or in `DATABASE_FILE` when that is set. On Vercel they are in the Turso database.

### Emailed ticket

**Email my ticket** sends the whole trip as one email: each part in order, with times, flight numbers, reference and price, and a calendar file (`server/src/account/ticketEmail.ts`). It goes only to the account's own address, once confirmed, so the app cannot be used to send mail to strangers. It is a summary, not something to board with, and it says so.

Set `SMTP_HOST` and the settings below it in `.env` to send for real. A Gmail account with an [app password](https://support.google.com/accounts/answer/185833) is free, and [allows about 500 a day](https://nodemailer.com/guides/using-gmail). Until then each email is saved in `data/outbox`, where you can open it in a mail app. That includes the codes. With `HOST` set to a public address nothing is saved there, and the app offers nothing that needs an email.

## Mode rules

`server/src/rules/modeRules.ts` is the only place a mode is chosen. The numbers are in `server/src/rules/thresholds.ts`. Distances are straight-line.

| Distance | Order of preference | Setting for the upper end |
| --- | --- | --- |
| up to 1.2 km | walk, cab, transit | `walkMaxKm` |
| 1.2 to 5 km | cab, transit, walk | `cabHopMaxKm` |
| 5 to 60 km | transit, cab, train, flight | `localMaxKm` |
| 60 to 500 km | train, transit or coach, cab, flight | `mediumMaxKm` |
| 200 to 500 km, from or to a city name | direct flight, train, transit or coach, cab | `cityFlightMinKm` for the lower end |
| over 500 km | flight, train, transit, cab | |

Legs to and from airports and stations use the same table without trains and flights, and walk only up to 0.8 km (`connectorWalkMaxKm`).

A mode is skipped when it has no service on the leg, or when the distance is outside its hard limits: walk 4 km, cab 350 km, transit 500 km, train 40 to 1,500 km, flight at least 100 km, or 30 km for a direct flight across water (`waterFlightMinKm`). So with no transit nearby you get a cab, and between two islands you get a flight.

Cabs run within 50 km of any town of 5,000 people. Coaches for trips over 60 km start within 10 km of a town of 20,000. No route by road or rail crosses a border listed as closed in `data/borders.ts`, such as Finland to Russia. These change, so check the list from time to time. Ferries are not included, and a trip that may need one says so.

Transit keeps to each city's hours: all night in New York, 04:15 to 23:45 in Dallas, 05:00 to 23:00 in Chennai (`hours` in `data/tariffs.ts`), and an assumed 05:00 to 23:45 elsewhere. Outside them the app looks for a night bus that stops within 1.5 km of both ends (`data/nightTransit.ts`). So far that is only Chennai's 18A, which passes the airport and Central. It uses a cab when the wait for transit is over 45 minutes (`transitWaitMaxMin`), and waits longer only when nothing else can make the trip. Other cities may have night buses that the app does not know, so check before you pay for a cab.

Airports are searched within 150 km, then 350 km. Time allowed at the airport is 150 minutes before an international flight and 90 before a domestic one, then 60 or 30 after landing. Stations get 20 before and 10 after.

To change a number, edit `thresholds.ts` or set an environment variable: `walkMaxKm` is `RULE_WALK_MAX_KM`.

## Booking on each provider's site

**Book trip** goes through the segments one at a time. Flights and trains come first, because they can sell out or go up in price, then cabs and transit in the order of travel. It opens the first site in a new tab (`booking/bookingLinks.ts`). When you come back, the same button marks that part as booked and opens the next site. It never presses itself, because the app cannot tell whether you bought anything, and browsers block tabs that open without a click.

When a flight with a live price is next, the app looks that price up again (`booking/priceCheck.ts`) on Kiwi.com or, if you book at the airline's live price, from the airline, and says if it stayed, changed or is no longer listed. A change moves the trip's total. The traveller can ask again at any time, at most once a minute. After booking, they can add the reference and what they paid, which then replaces the app's own price.

| Segment | Opens | Filled in |
| --- | --- | --- |
| Flight, one airline | The airline's own site, or Kiwi.com if that site's links cannot carry the trip | Route, date and travellers. You pick the flight number the app shows |
| Flight, mixed airlines | That trip on Kiwi.com, which sells it in one go | Flights, date, travellers |
| Cab | Uber in the 74 countries where it runs, else cab companies near the pickup on Google Maps | Pickup and drop-off. Uber's link has no date or time |
| Transit | Ticket or fare page in New York, London, Paris, Dallas, Chennai and Bengaluru, and the route on Google Maps | Only the route |
| Train | The operator's site | Stations, date and time on Deutsche Bahn within Germany. Nothing elsewhere |

No airline publishes a link that opens one chosen flight, so the app opens the closest page that worked (`data/airlineSites.ts`), checked on 26 December 2026:

- **Lists that day's flights:** Qatar Airways, Emirates, Etihad, United, Virgin Atlantic, Alaska, JetBlue, Frontier, Ryanair and Wizz Air. American should too, but asked the test browser to prove it was not a robot.
- **Fills in the search form:** Delta, KLM, Air France, Lufthansa, SWISS and Austrian. The Lufthansa group's form can change the departure airport to its own default, such as New York, unless the link also gives the airport's name, so it does.
- **Opens with nothing filled in:** every other airline, including British Airways and Cathay Pacific. When a live price came from Kiwi.com, its page for that exact flight comes first instead.

Uber's website, the Google Maps cab search, airlines and Deutsche Bahn publish no link format for this, so those links may stop filling things in. Add sites in `data/airlineSites.ts` and `data/bookingSites.ts`.

The app cannot see what you buy elsewhere, so a segment counts as booked only when you mark it (`booking/checklist.ts`). If you mark one as not available, the app stops the rest, lists what you may need to cancel, and offers a new plan. Booking the new plan carries on from the parts it still uses, and lists the ones it does not. It cannot cancel anything on another site. It asks for no name, and an email address only for an account. Opening a cab or route link sends those two addresses to Uber or Google.

## Booking helper

A panel in the corner of the page (`web/src/Helper.tsx`). It cannot buy, pay or cancel, and says so.

- **Ready answers** need no key and send nothing: what would be cheaper, what could go wrong, and what to check on the booking site (`web/src/advice.ts`). A button applies the change.
- **Typed questions** need `ANTHROPIC_API_KEY`. Claude then answers from the trip on screen, compares days, changes the flight, ride, dates or travellers, checks a price again, and records what the traveller says they booked (`server/src/assistant/`). It uses the same code as the buttons. Booking references are not sent with the trip.

Typed questions cost money. Each visitor can ask 20 in 10 minutes, and `ASSISTANT_DAILY_LIMIT` caps all visitors together. Conversations are kept in memory for two hours. The default model, Claude Opus 5.6, needs Anthropic's 30-day data retention. Tested against a stand-in for the model, not yet with a real key.

## Booking agent

This runs with `BOOKING_MODE=simulate`, against pretend providers. It is ready for providers that can be booked directly, such as Duffel.

`server/src/booking/bookingAgent.ts` is ordinary code, not a language model, because it handles money and must behave the same way every time.

- It books in the order of travel, one segment at a time. A flight can therefore fail after the cab before it is booked, and the agent then cancels that cab.
- If a segment fails, it cancels the others in reverse order. The booking ends as `rolled_back` with a total of zero, or `needs_attention` if a cancellation also failed.
- It retries outages and timeouts with the same idempotency key. A booking that timed out is cancelled in case it went through.
- It refuses a fare above the quote.
- Re-planning repeats the search without the service that failed.
- Fares are whole minor units (cents, yen). The total is converted at the rates saved with the itinerary, and also shown in the currencies charged.

## Where the prices come from

- **Live flights:** `providers/live/kiwi.ts` and `providers/live/googleFlights.ts`. One way, for the travellers and cabin asked for. A round trip is priced as two one-way tickets, which can cost more than a return ticket. When Kiwi.com lists no direct flight but one was recorded, the recorded one is offered too, at an estimated price.
- **Estimated flights:** `providers/mock/flight.ts` finds the airlines and `providers/mock/fareModel.ts` sets the price. The model was fitted to 13 route averages from OAG's 2025 figures. It is within 14% on half of them and 30% on all of them. Against live Kiwi.com fares on 17 routes for one day in February 2027, estimates ran from less than half to 4.5 times the live price, so treat a single fare as a rough guide. Budget airlines on short routes are often far cheaper.
- **Recorded timetable:** `data/timetable-winter.json` (January to March 2026) and `data/timetable-summer.json` (July to September 2026), worked out from aircraft transponder signals. Gate times are inferred from take-off and landing. Coverage is thin where there are few receivers, and airlines change timetables, so these times are a guide. In the same check, 40 of 115 live direct flights had the same flight number in the timetable, and 32 of those left within 15 minutes of the recorded time.
- **Aircraft:** no fare source used by default names one, so it comes from the same transponder records, matched by airline, route and flight number or departure time. The app marks it "usual", names two types when they alternate, and says "Not known" when there is no match. Google Flights names the aircraft itself.
- **Changing airline:** estimated trips join only airlines in one alliance or with the same owner (`data/alliances.ts`). If nothing else reaches the place, it joins unrelated airlines, allows at least 150 minutes for the change, and says that each needs its own ticket. A route flown over twice the direct distance plus 500 km is used only when there is no other.
- **One ticket or several:** Kiwi.com mixes in trips on separate tickets without marking them, so the app also asks for trips on one ticket only, and marks the rest "May be separate tickets". Other sources go by which airlines are partners. Each change between separate tickets counts as 150 US dollars when flights are ranked (`USD_PER_SEPARATE_TICKET` in `planner/legs.ts`), and one with under 2 hours is offered only when nothing else is.
- **A failed live search** is asked once more. If that fails too, the price note says why.
- **Taxi and transit rates:** `data/tariffs.ts`, with the source of each. Cities change these about once a year. Chennai has no official cab rate, so its fares follow reported airport counter prices, include a night charge, and are marked as estimates. Night charges in other cities, tolls, tips and fuel surcharges are not included. Ride-hailing apps such as Uber publish no fares that this app can look up.
- **Exchange rates:** [Frankfurter](https://frankfurter.dev), then [ExchangeRate-API](https://www.exchangerate-api.com), then rates saved in the code.

## Plug in a real provider

1. Implement the interface in `server/src/providers/types.ts`: `CabProvider`, `TransitProvider`, `TrainProvider` or `FlightProvider`. Each has a search plus `book` and `cancel`. The files in `providers/mock/` are working examples.
2. Add it to the table in `server/src/providers/registry.ts`, under a name.
3. Put its key in `.env`, and select it, for example `FLIGHT_PROVIDER=duffel`.

```ts
export class DuffelFlightProvider implements FlightProvider {
  readonly name = 'Duffel';
  readonly live = true;
  constructor(private readonly token: string) {}

  async search({ pairs, departAfter }) { /* each pair's from.code and to.code are IATA codes; return Offer[] */ }
  async book({ offer, traveler, idempotencyKey }) { /* return { confirmationId, fare } */ }
  async cancel({ confirmationId, idempotencyKey }) { /* succeed if there is nothing to cancel */ }
}
```

Three rules matter:

- Throw `ProviderError` with the right code. `TIMEOUT` means it may have been booked, so the agent cancels it.
- Honour `idempotencyKey`, or a retry can book twice.
- Return times in UTC and fares in the currency you will charge.

Candidates: Duffel for flights, because it sells tickets as well as searching. Amadeus closed its self-service API in July 2026. For cabs, Uber; Google Directions or Transitland for transit. Check their current terms, because many search APIs do not include booking. A geocoder such as Mapbox or Google Places is one class in `server/src/geocoding/geocoders.ts`.

## Before real use

- **Ask Kiwi.com first**, as described above. Its public server is not promised to stay up or to allow a public app.
- **Hosting.** `docker build -t door-to-door .`, then `docker run -p 3001:3001 -v trips:/data --env-file .env door-to-door`. Put it behind a host or proxy that adds HTTPS, and set `TRUST_PROXY=1`, or all visitors share one limit. `.env` settings win over the image's, so leave `HOST` and `DATABASE_FILE` out of that file.
- **Vercel.** `vercel.json` has the build settings, so importing the GitHub repository is enough, and each push to `main` puts a new version up. `scripts/build-vercel.mjs` lays the app out as static pages and one function (`server/src/vercel.ts`).
  - It needs a [Turso](https://vercel.com/marketplace/tursocloud) database, because Vercel keeps no files. Connect one to the project under Storage. That sets `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.
  - Other settings from `.env.example` go under Environment Variables. `HOST`, `PORT`, `TRUST_PROXY` and `DATABASE_FILE` are not used there, `BOOKING_MODE` has to be `links`, and `RETENTION_DAYS` is 30 unless you set it (0 keeps everything).
  - Limits are counted by each running copy of the function, so a visitor can get somewhat more than the numbers below.
  - Vercel's free Hobby plan is for personal, non-commercial use.
- **Database.** `DATABASE_FILE` keeps trips in SQLite, which suits one machine. Without it they go to `data/bookings.json`, with accounts in `data/accounts.db`. All hold the traveller's places, dates and references, and with `BOOKING_MODE=simulate` names and emails.
- **Limits.** One visitor can make 30 plans in 10 minutes (`server/src/limits.ts` has them all). They are counted in memory, for each server process.
- **Email.** Set up `SMTP_HOST`. Without it a public server cannot reset a forgotten password. Many emails from a personal Gmail address can be marked as spam, so use a mail service and your own domain once there are real users.
- **Accounts need HTTPS.** Set `TRUST_PROXY`, so that the app knows the connection is secure and marks its cookie that way.
- **Privacy.** A trip saved to an account opens only for that account. Anyone with the link can open any other trip. Travellers can delete a trip, and `RETENTION_DAYS` deletes old ones. The note at the foot of the page says what is kept and where data goes. Have it checked for the countries you serve.
- `.github/workflows/ci.yml` runs every check once the code is on GitHub.
- If `data/bookings.json` is damaged, the app starts without it and keeps a copy beside it, named `bookings.json.damaged-` and a number.
- `GET /api/health` answers `{"ok":true}`, for whatever watches the server.
- If the server stops part-way through a booking, that booking is marked `needs_attention` on restart.
- Trips are for up to 9 adults and children, plus infants on laps. Flight sources price the whole party. Trains and transit count an adult fare for each person with a seat, without child discounts, and cabs count one car for every four people (`planner/party.ts`). Estimated flights add 10% of an adult fare for each infant, which is a rough guide.
- Airline links were checked in a browser for one adult only. For more people the app asks the traveller to check or set the number on the site.
- Payment and seat choice are not handled, and visa rules are only linked to.
- Water crossings use a coastline map and a list of bridges in `server/src/data/groundLinks.ts`. A routing API would be more exact.

## Data credits

Timetable: derived from [MrAirspace/aircraft-flight-schedules](https://github.com/MrAirspace/aircraft-flight-schedules), built on [ADSB.lol](https://www.adsb.lol/) data. Both timetable files are available under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/): keep this credit, and share any changed version of them under the same licence. To refresh them, download two of its quarterly `detailed` files into a folder, run `npm i --no-save @duckdb/node-api`, then `node scripts/build-timetable.mjs <folder>`. A few airlines missing from the route list below were added from the same data.

Airlines and routes: [Jonty/airline-route-data](https://github.com/Jonty/airline-route-data). That repository states no licence, so check with its author before you sell or redistribute the app.

[OurAirports](https://ourairports.com/data/) and [Natural Earth](https://www.naturalearthdata.com/), both public domain. Refresh with `npm run data:build`. The route map's coastline (`web/src/land.json`) is also Natural Earth, and `node scripts/build-map.mjs` rebuilds it. The typeface is [Geist](https://github.com/vercel/geist-font), under the Open Font License in `web/src/fonts`. Address search uses © OpenStreetMap contributors. Suggested cities come from [GeoNames](https://www.geonames.org/), under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); `scripts/build-places.mjs` refreshes them.
