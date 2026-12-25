# FatSecret in hyPer

FatSecret granted hyPer Premier Free access on 2026-11-16 (United States
dataset, unlimited calls, barcode lookup, autocomplete, food categories) and
answered hyPer's questions in writing the same day. This page is what the
code is built to. The key and secret live only in the backend's settings:
never in this repository, a pull request, a chat or the app.

## What hyPer uses FatSecret for

- **Brand search.** Typing in Log food > Search lists plain food from the
  app's own cleaned USDA list first, then packaged and restaurant food from
  FatSecret under "Brands". FatSecret is asked for brands only: its plain
  foods are USDA's, which the app already carries.
  The phone keeps each account's last 50 answered searches for 30 days
  (`src/lib/keptSearches.ts`), so the same words show their foods at once. A
  phone that has not yet been told FatSecret is off still shows those.
- **Barcodes.** The scanner asks FatSecret first, then USDA's branded records,
  then Open Food Facts.
- Not used yet: autocomplete and food categories.

## Their rules, and how the code keeps them

**Storage.** Their answer: "Raw nutritional data cannot be stored on your
servers for more than 24 hours. However, Food IDs and aggregated totals (such
as daily calorie and macro counts) can be stored on your servers indefinitely.
Additionally, you are fully permitted to store all historic raw data and
nutritional values locally on the user's device inside the app indefinitely."

- A FatSecret food's row in `foods` is a stub: `external_source = 'fatsecret'`,
  `external_id = '<food id>:<serving id>'`, the name "Brand food" and zeros.
  The food's name, serving and numbers are kept on the phone under those IDs
  (`src/lib/deviceFoods.ts`).
- Every read of logged food fills stubs in from the phone
  (`fetchNutritionLogsWithFoods`). A phone that does not hold a food (a new
  phone, a reinstall, the test app beside the released one) asks FatSecret
  for it again by ID and keeps the answer (`src/lib/deviceFoodRefill.ts`).
  A food that cannot be read stays "Brand food" with no numbers, and the
  weekly calorie estimate waits for a complete read instead of counting it
  as nothing.
- A built meal stores its FatSecret ingredients as IDs only
  (`encodeMealComposition`); the meal's own totals, an aggregate, stay on the
  server.
- `food-lookup` stores nothing FatSecret says about a food. It caches only
  which food ID a barcode belongs to.
- A barcode's catalog answer (FatSecret, USDA or Open Food Facts) is kept on
  the phone, per account, for 30 days (`src/lib/keptBarcodes.ts`), so a rescan
  asks no catalog. It is used only after the person's own saved products have
  been read and hold none for that code.
- `mcp` (Remote MCP server) hydrates FatSecret stubs live per request via
  `food.get.v6` (`supabase/functions/_shared/fatsecret.ts`) so connected AI
  assistants see accurate brand names and daily totals without storing or
  caching any FatSecret food data on hyPer's servers (and `agent_actions` keeps
  only `"Brand food"` / `0` kcal for stub items).
- `food-lookup` answers FatSecret lookups only for builds that send
  `keeps: 'device'`. An older build, which saved FatSecret's name and numbers
  on the server, is told FatSecret is off and uses the other providers.
- The app takes a FatSecret barcode answer only when it says
  `configured: true`. An older `food-lookup` answers without it and cannot
  read a food again by ID, so the app passes its answer over and uses the
  other providers. Either side can therefore ship first: FatSecret is in use
  only when both the app and the function are the new ones.

Two edges are judgment calls rather than settled: a saved meal's name is
prefilled from its foods' names and the user keeps or edits it, and a meal
made of a single brand food has totals equal to that food's numbers. Both are
the user's own saved meal; ask FatSecret if certainty is wanted.

**Advice.** Their answer: working targets out on the device and saying it is
not medical advice "is completely acceptable".

**Credit.** Their answer: a plain text line "Powered by fatsecret Platform
API" under search results, plus the sign-in or About screen, the website and
the App Store description, "is sufficient". In the app: under Brands in
Search, on the scan screen, on the sign-in screen and in You > About, and on
the website and in the App Store description.

**Access.** FatSecret issues tokens only to the addresses listed for the key
in its developer console. Supabase functions call out from changing
addresses, so the key has to allow them (Premier keys take address ranges) or
the token request has to go through a host with a fixed address.

## Switching it off

It is on in production (brand foods are being logged as stubs, checked
2026-12-21).

Setting `FATSECRET_ENABLED` to anything but `1` switches FatSecret off without
a deploy: brand results disappear from Search, the scanner falls through to
the other providers (a product a phone scanned in the last 30 days keeps its
FatSecret answer there until then), and brand foods already logged keep showing
from the phone.
