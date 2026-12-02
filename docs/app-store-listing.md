# App Store listing kit

Everything App Store Connect asks for before the public release, ready to copy
or upload. Updated 2026-11-28 for the settled v1 release decisions: free with
no purchases, United States only, 18 and over, `https://thehyper.app`, Gemini
for food analysis, FatSecret brand/barcode lookup (with on-device brand food
storage), optional connected AI assistants via MCP (`https://mcp.thehyper.app`),
WHOOP / Mac worker / GPS runs hidden from new accounts (and background
location/audio omitted from release builds), and Sentry crash reporting on.

## Web addresses

| Page | Address |
|---|---|
| Home (marketing URL) | https://thehyper.app/ |
| Privacy policy | https://thehyper.app/privacy/ |
| Terms of use | https://thehyper.app/terms/ |
| Support | https://thehyper.app/support/ |
| Food data credits | https://thehyper.app/support/#credits |
| OAuth consent (MCP) | https://thehyper.app/oauth/consent/ |

The public pages live in `site/` and are served from `thehyper.app` by the
Cloudflare Worker (`cloudflare/worker.ts`, PR #256). If the site ever moves to
another domain, update these addresses, the files under
`native/fastlane/metadata/`, and `native/src/lib/links.ts` together.

## Listing text

Upload-ready in [native/fastlane/metadata](../native/fastlane/metadata), in the
layout fastlane's `deliver` reads, so the existing App Store Connect key can
upload it. The text is repeated here for reading.

| Field | Limit | Value |
|---|---|---|
| Name | 30 | hyPer: Lifting & Nutrition (26) |
| Subtitle | 30 | Lift, log meals, build muscle (29) |
| Keywords | 100 bytes | gym,workout,food,calorie,counter,macro,protein,bulk,hypertrophy,program,volume,weight,barcode,diet (98) |
| Promotional text | 170 | Every set and every meal in one app. Weekly volume for each muscle, calorie and protein targets that follow your weight, and AI meal estimates you check before saving. (167) |
| Description | 4,000 | [description.txt](../native/fastlane/metadata/en-US/description.txt) (about 2,000) |
| Primary category | | Health & Fitness |
| Secondary category | | None |
| Apple ID | | 6792985997 (`APP_STORE_ID` in `native/src/lib/links.ts`) |
| Copyright | | 2026 Sinan Taylan |
| Support URL | | https://thehyper.app/support/ |
| Marketing URL | | https://thehyper.app/ |
| Privacy policy URL | | https://thehyper.app/privacy/ |

Keywords skip words already in the name and subtitle (`hyPer`, `lifting`,
`nutrition`, `lift`, `log`, `meals`, `build`, `muscle`), which Apple indexes on
their own. "hyPer: Lifting & Nutrition" is already reserved on App Store
Connect (Apple ID `6792985997`).

## Review information

Reviewer notes: [notes.txt](../native/fastlane/metadata/review_information/notes.txt).

The demo account's email and password, and the owner's contact name, phone
and email, are entered in App Store Connect or kept in the private ship
config. They never go in this public repo. The demo account must:

- never expire, and skip email confirmation (created already confirmed);
- hold a program, about two weeks of workouts and food, and weigh-ins;
- have enough AI requests a day for a reviewer to try the feature;
- have `early_access = false` (no WHOOP, Mac worker or GPS runs).

## App privacy answers

"Do you or your third-party partners collect data from this app?" **Yes.**

For every type below: **not used for tracking**.

| Category › type | Collected | Purpose | Linked to the user |
|---|---|---|---|
| Contact Info › Name | Yes | App Functionality | Yes |
| Contact Info › Email Address | Yes | App Functionality | Yes |
| Health & Fitness › Health | Yes (weight, body details, food and nutrition logs, targets) | App Functionality | Yes |
| Health & Fitness › Fitness | Yes (workouts, sets and logged activities) | App Functionality | Yes |
| User Content › Photos or Videos | Yes (meal photos sent for AI analysis) | App Functionality | Yes |
| User Content › Other User Content | Yes (notes, meal descriptions, goals typed for target suggestions) | App Functionality | Yes |
| Identifiers › User ID | Yes (account ID) | App Functionality | Yes |
| Diagnostics › Crash Data | Yes | App Functionality | No |

Everything else: **not collected**. That includes Location (GPS runs are hidden
from new accounts and release builds omit background location), Contacts,
Financial Info, Purchases, Browsing History, Search History, Usage Data,
Sensitive Info and Device ID.

Notes on the calls:

- Meal photos are not stored by hyPer, but Google keeps them for a limited
  time for abuse checks, which is longer than "processed in real time", so
  they are declared. Marking them linked is the cautious choice.
- Crash data is "not linked" only if the crash reporter never receives the
  account ID or email (`native/src/lib/crashReporting.ts` strips user identity,
  breadcrumbs and query strings). If its setup keeps a per-install identifier,
  also declare Identifiers › Device ID, App Functionality, not linked.
- Optional connected AI assistants (MCP at `https://mcp.thehyper.app`) only
  access data a user explicitly authorizes via OAuth 2.1, under that user's
  own account and RLS session; actions are logged in `agent_actions` for 1-tap
  Undo and deleted with the account.
- If GPS runs or WHOOP ever ship to new accounts later, revisit the listing,
  reviewer notes and privacy policy before enabling them.

## Age rating answers

Answer the questionnaire so it describes the app, then raise the result to
18+ with the override at the end (Gemini's terms require users to be 18 or
older).

| Question | Answer |
|---|---|
| Parental controls | No |
| Age assurance | No |
| Unrestricted web access | No (the only web views are the sign-in and legal/support sheets) |
| User-generated content | No (custom exercises are private once the backend cutover lands) |
| Messaging and chat | No |
| Advertising | No |
| Profanity or crude humor | None |
| Horror or fear themes | None |
| Alcohol, tobacco or drug use or references | None |
| Medical or treatment information | None |
| Health or wellness topics | Yes (calorie and nutrition tracking) |
| Sexual content or nudity | None |
| Violence (all kinds) | None |
| Simulated gambling, gambling, contests, loot boxes | None / No |
| Made for Kids | No |
| Age rating override | 18+ |

If Apple's form uses other labels, the intent is: no to everything except
health or wellness topics, then raise the rating to 18+.

## Other App Store Connect answers

| Question | Answer |
|---|---|
| Price | Free |
| In-app purchases | None |
| Availability | United States only |
| Content rights: third-party content | Yes, with the rights to use it (Open Food Facts under ODbL, USDA public data, FatSecret Premier Free under its API terms) |
| Advertising identifier (IDFA) | No |
| Encryption | Already answered by the build (`usesNonExemptEncryption: false`) |
| Regulated medical device, if asked | No |
| EU trader status | Owner's declaration (non-trader for a free hobby app) |
| License agreement | Apple's standard EULA; the terms page covers the app's own rules |
| Version release | Manual |

## Credits

Required by the data sources, placed on the support page, in the App Store
description, under You › About, on the sign-in screen, on Scan, and under
Brands in Search:

- Open Food Facts: "Product data from Open Food Facts, made available under
  the Open Database License (ODbL)", linking to world.openfoodfacts.org and
  the licence.
- USDA: "Nutrient data from the U.S. Department of Agriculture, Agricultural
  Research Service, FoodData Central." Public domain; credit is requested,
  not required.
- FatSecret: "Powered by fatsecret Platform API" (per FatSecret's written
  2026-11-16 approval in [fatsecret.md](fatsecret.md)), linking to
  fatsecret.com / platform.fatsecret.com.
- AI: results are marked as estimates; the policy names Google Gemini and
  Tavily.

## True before publishing

Each statement in the public pages and listing must be true before submission:

| Statement | Status |
|---|---|
| The app asks permission before the first AI request | Done (PR #226) |
| Deleting an account cuts the Sign in with Apple link | Done (PR #260, `APPLE_*` secrets set, `apple-auth-token` & `delete-account` deployed) |
| Crash reports carry no name, email, account ID or logged data | Done (PR #226 + Sentry `hyper` DSN & upload token saved in `~/.hyper-ship/.env`) |
| Google's paid Gemini service is used | Confirmed (paid Gemini billing tier) |
| Backups expire within 7 days | Confirmed (Supabase Pro plan) |
| Account emails come from a real email sender | Configured (Resend SMTP on `mail.thehyper.app`) |
| WHOOP, Mac worker and GPS runs are hidden from new accounts; no run background modes | Done (PR #226 + PR #260) |
| Minimum age is 18 | Done (PR #226) |
| Custom exercises & USDA foods are private; AI has daily budget & per-user limits | Done (production cutover completed 2026-11-29) |
| FatSecret brand food details stay on-device (stubs on server) | Code merged (PR #243) + `food-lookup` deployed; clear 47 legacy pre-rule rows before launch |
| Live `thehyper.app` privacy, terms & support pages match v1 | Done (deployed live on Cloudflare, PR #256 merged) |
| `APP_STORE_ID` is filled in `native/src/lib/links.ts` | Done (`6792985997`) |

These pages are plain-language documents written from what the code does.
They have not been reviewed by a lawyer.
