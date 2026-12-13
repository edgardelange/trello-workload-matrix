# Data model, storage, concurrency and security

This document describes how MIM Workload Matrix stores data, what the Trello
Power-Up client library allows and limits, how concurrent edits are handled,
and the security implications of public JavaScript working with private
Trello data.

## 1. Verified Trello capabilities

Verified against the official documentation (developer.atlassian.com,
*Power-Ups → Client Library*, pages "Getting and setting data", "Accessing
Trello data", "board-buttons", "t.modal", "card-badges"):

| Need | Capability | Result |
|---|---|---|
| Card matrix | `card-back-section` with an iframe | ✔ |
| One badge on the card front | `card-badges` (static badge, colours `green`, `yellow`, `light-gray`, …) | ✔ |
| Board-level views | `board-buttons` → `t.modal({ fullscreen: true, args })`, read with `t.arg()` | ✔ |
| All cards of the board | `t.cards('id','name','url','idList','labels','members','customFieldItems')` | ✔ only *visible* cards: archived cards and cards in archived lists are excluded – exactly the "non-archived" requirement |
| Workload data of **other** cards | `t.get(<cardId>, 'shared', key)` – "scope … or the ID of a card on the current board" | ✔ no REST API token needed |
| Writing allocations from the board view | `t.set(<cardId>, 'shared', key, value)` – "you can set data on a card from any context by calling t.set with its ID" | ✔ |
| Lists, labels, custom fields | `t.lists(...)`, `t.board('labels','customFields')`, card field `customFieldItems` | ✔ no extra authorisation |

**Conclusion:** no OAuth flow, API key or user token is required. The
Power-Up only uses the client library, which acts with the permissions of the
user viewing the board. Custom fields are read through the same client
library; if a board has no Custom Fields Power-Up enabled, the values are
simply empty and the "card members" / "work labels" defaults are used.

`pluginData` is *not* a field of `t.cards()`. The board views therefore read
the data of each card with one `t.get(<cardId>, …)` call. These calls are made
with at most 6 in parallel and a progress indicator is shown. The
documentation names no rate limits for these client-side calls. On boards with
hundreds of cards, loading takes a few seconds.

## 2. Where data lives

All data is stored with `t.set` / `t.get` using **shared** visibility. Nothing
is stored in this repository, on GitHub Pages or with any third party.

| Scope | Key | Content |
|---|---|---|
| board / shared | `wmc` | Board configuration **and** available capacity |
| card / shared | `wmd` | Workload estimates, Phase Planning mappings and legacy scheduling allocations of that card (the last two separately versioned) |

Browser storage (on the user's own device only):

| Storage | Key | Content |
|---|---|---|
| `localStorage` | `wm.tab`, `wm.overview.<boardId>`, `wm.planning.<boardId>` | Last tab and filter choices (ids, label ids and the selected responsibility / delivery values) |
| `sessionStorage` | `wm.pending.<cardId>` | Edits not yet confirmed by Trello, kept up to 30 s so they survive an iframe reload (ids and numbers only) |

### Board configuration (`wmc`)

```json
{
  "v": 1, "rev": 4, "seq": 15, "lang": "nl",
  "people": [{ "id": "p1", "n": "Edgar", "x": 0 }, { "id": "p4", "n": "Extern", "x": 1 }],
  "stages": [{ "id": "s5", "n": "Brainstorm" }, { "id": "s6", "n": "Ontwerp" },
             { "id": "s15", "n": "Deploy to customer", "ms": 1 }],
  "phases": [{ "id": "f10", "n": "3.2", "a": "2026-01-05", "b": "2026-02-13", "lb": [] }],
  "lp": "Werk", "hpd": 8, "xc": 0, "lists": [],
  "resp": { "src": "members", "cf": "" },
  "del": { "src": "labels", "cf": "" },
  "cap": { "p1": { "f10": 80 } },
  "pp": 1
}
```

- `stages[].ms`: 1 = milestone. It is a Phase Planning row only, never a
  workload column, and is not counted in totals or the badge.
- `pp`: the Phase Planning migration has been applied. A configuration stored
  before Phase Planning (no `pp`) gets *Deploy to customer* appended once, on
  read. Its id is `s` + (stored `seq` + 1), so every reader derives the same
  id until the next save stores it. A removed milestone is never re-added.

- `x`: 1 = external party. `xc`: 1 = external parties take part in capacity.
- `phases[].lb`: explicit Trello label ids mapped to the subphase. When empty,
  a label named `<lp> <phase name>` (e.g. `Werk 3.2`) or exactly the phase name
  is recognised automatically (case and spacing ignored, no partial matches).
- `hpd`: hours per working day, shown only as a reference next to the
  capacity matrix (working days × hours). Capacity is never derived
  automatically.
- `cap`: available remaining capacity per person and subphase (sparse; absent =
  not configured).
- Removed people, stages and subphases get `"off": 1` (**soft delete**). They
  keep their id and name, so stored data keeps a valid reference and can be
  restored.

### Card data (`wmd`)

```json
{
  "v": 1,
  "e": { "p1": { "s5": 2, "s6": 4.5, "s7": "na", "s9": 0 } },
  "a": { "v": 1, "p": { "p1": { "h": { "f10": 4, "f11": 2.5 }, "b": 6.5 } } },
  "m": { "v": 1, "s": { "s6": ["f10", "f11"], "s8": ["f11"], "s15": ["f13"] }, "l": 1 }
}
```

- **`m` – Phase Planning.** It is versioned on its own (`m.v`). Per
  development stage or milestone, it holds a **collection** of stable subphase
  ids. A single stored id (`"s6": "f10"`) is read as `["f10"]`. Percentages
  and allocated hours are **never** stored: they are always calculated as
  remaining hours ÷ number of selected subphases. `l: 1` means "keep the legacy
  allocation `a` of this card until the Phase Planning calculation is
  adopted". Edits are per-cell select/deselect operations. They are
  idempotent, so concurrent selections by different users merge without
  overwriting each other.
- **`e` – workload estimates.** Per person and development stage: a number of
  estimated *remaining* person-hours, `0` (no work remains) or `"na"`
  (explicitly not applicable). A **missing** cell means "no estimate yet". It
  is never stored as 0. Storage is sparse.
- **`a` – scheduling allocations.** These are separate from the estimates and
  have their own version (`a.v`). Per person: hours per project subphase (`h`),
  and `b`, the person's remaining estimate when the allocation was saved.
  Allocations are written **only** by the Capacity Planning view. They are not
  split by development stage. Once a card has Phase Planning, `a` is used only
  until the user resolves the migration (see below).
- Totals are never stored. They are always calculated from these values.
- Hours are kept with at most two decimals, and sums of estimates use integer
  hundredths (no floating-point drift). Phase Planning shares (e.g. ⅓ h) are
  kept unrounded. Their sums are cleaned of floating-point noise below
  10⁻⁸ h and rounded only for display, so no hours are lost or duplicated.

### Allocation source per card

| Card data | Source | Planning uses |
|---|---|---|
| no mapping on any workload stage | `legacy` | `a` and work labels (table below) |
| mappings, no `a` | `phase` | the mappings only: per person and stage, R_stage ÷ n to each selected subphase; unassigned stages are unallocated |
| mappings and `a`, no `l` | `migrate` | `a` (unchanged) – flagged *Migratie: kies bron* |
| mappings, `a` and `l: 1` | `kept` | `a` |

*Adopt new calculation* removes `a` (with the usual conflict check) and
clears `l`. Exactly one source counts per card, so hours are never counted
twice. A subphase that is later removed keeps its share in the *removed
subphase* column. It is not silently redistributed.

### Allocation rules (legacy)

For each card and person, with *R* the person's known remaining estimate and
*L* the subphases recognised from the card's labels:

| Situation | Result | Status |
|---|---|---|
| Explicit allocation, sum = R, `b` = R, all phases in L | as stored | `ok` (confirmed) |
| No explicit allocation, exactly one label | all of R to that phase | `auto` (confirmed) |
| No explicit allocation, several labels | nothing allocated, R unallocated | `multi` |
| No explicit allocation, no label | R unallocated | `nolabel` |
| Explicit, sum < R | as stored + rest unallocated | `partial` |
| Explicit, `b` ≠ R (estimate changed afterwards) | as stored, **never adjusted** | `changed` |
| Explicit, hours on a phase whose label was removed | as stored, **never deleted** | `label` |
| Explicit, sum > R | as stored, reported | `conflict` |

"Split equally", "rest to …" and "clear" are explicit buttons in the
allocation editor, and nothing is saved until the user clicks *Save*. Saving
records the current estimate as the new basis `b`.

### Size limits

"The size limit on the resulting stringified object is 4096 characters per
scope/visibility pair." The Power-Up refuses to write above 4000 characters
and shows an error. Typical sizes:

- a card with all 20 cells filled and 4 allocations over 5 subphases: ≈ 1,100 characters;
- the same card with every Phase Planning cell selected: under 1,500 characters;
- the default configuration: ≈ 900 characters; with dates, label mappings and full capacity: under 2,000 characters.

The settings screen shows the current configuration size. Very many people or
subphases with long names can reach the limit. Soft-deleted items also count.

## 3. Concurrent updates

Trello: "Shared storage operations are not atomic." Every `t.set` rewrites the
shared data of that scope.

Mitigations:

1. **Deltas, not snapshots.** Every edit is a small operation ("person p1,
   stage s6 = 4.5"). Right before writing, the latest data is read again and
   only the operations are applied to it.
2. **No silent overwriting.** Each operation carries the value the user saw.
   If the stored value was changed by someone else in the meantime, that
   operation is *not* written. The user gets a clear message and the view
   shows the current value. This applies to estimate cells, allocations and
   capacity values.
3. **Read-back verification.** After writing, the data is read back and every
   operation is checked. If a concurrent write landed in between, the user is
   informed (or, for operations without a seen value, they are re-applied with
   back-off).
4. **One key per scope.** Estimates and allocations share one key per card, so
   two different keys of the same scope can never overwrite each other.
5. **Batching.** In the card matrix, edits are collected while the user works
   in the matrix. They are written when focus leaves the matrix, after 3.5 s
   idle or when the page is hidden. This reduces writes, and it avoids the
   card-back iframe reload that Trello performs after every data change
   interrupting typing. Unsaved edits survive such a reload via
   `sessionStorage`.
6. **Optimistic locking for settings.** The configuration has a revision
   number, and saving is refused if someone else saved in the meantime.
   Capacity values are written as operations. A settings save always keeps the
   latest stored capacity, so capacity edits and settings edits do not erase
   each other.
7. **Estimate check before allocating.** The allocation editor refuses to save
   if an estimate on the card changed after the editor was opened.

**Remaining risk:** another write landing in the few milliseconds between the
read and the write of an operation can still be lost if the read-back does not
reveal it (for example because of Trello's local cache). This is unlikely in
normal team use, but it cannot be excluded without server-side atomic
operations, which Trello does not offer for Power-Up storage.

## 4. Security of public JavaScript with private data

- **No credentials.** No API key, token or OAuth flow, and no REST API calls.
  The client library acts with the permissions of the viewing user.
- **No data leaves Trello.** A Content-Security-Policy in every page allows
  scripts and connections only to this site and `p.trellocdn.com`, with no
  plugins and no forms. There is no analytics, tracking, third-party fonts or
  CDN. The Inter font is used only if it is installed locally.
- **No markup injection.** Names (people, stages, subphases, cards, labels,
  custom field values) are inserted with `textContent`, never as HTML. Stored
  data is validated on read: strict id patterns, prototype-polluting keys
  ignored, numbers range-checked.
- **CSV injection.** Exported text starting with `=`, `+`, `-`, `@`, tab or CR
  is prefixed with an apostrophe so spreadsheet programs do not execute it.
- **`no-referrer`.** Trello passes its context in the URL fragment, which is
  never sent to GitHub Pages. GitHub only sees normal static file requests.
- **No project data in the repository.** Tests and previews use fictional data
  ("Topic A", "Person A"). The only names in the code are the default rows
  required by the specification (Edgar, Marcel, Kevin, Extern), which a board
  administrator can rename.
- **Permissions.** Read-only members see everything but cannot edit (inputs
  are read-only). "Admins only" for settings is a usability guard: Trello lets
  every member with write access write shared Power-Up data. Board members are
  trusted.
- **Visibility.** Shared Power-Up data has the visibility of the board and can
  be read through the REST API (`GET /cards/{id}/pluginData`) by anyone with
  read access. **Use private boards.**
- **Supply chain.** Anyone who can push to this repository can change the code
  that runs in your boards. Use two-factor authentication and branch protection
  on `main`, and review every change.
- **Lifetime.** Disabling the Power-Up on a board may delete its stored data.
  Trello keeps no history of Power-Up data. Export to CSV regularly if you need
  a record.
