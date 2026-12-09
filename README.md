# MIM Workload Matrix – Trello Power-Up

A free, fully client-side Trello Power-Up to **estimate, analyse and plan the
remaining work** of tasks.

> This is **not** time tracking. Every value is an estimate of the
> **remaining person-hours**, never hours already worked.

The Power-Up has three separate views:

1. **Workload Matrix** (*Werklastmatrix*), on the back of each card: an
   editable person × development-stage matrix of estimated remaining hours.
2. **Workload Overview** (*Werklastoverzicht*), board level: aggregated
   remaining workload with filters, charts, task breakdown and CSV export.
3. **Capacity Planning** (*Capaciteitsplanning*), board level: schedules the
   remaining workload over project subphases and compares it with the
   available capacity per person.

**Estimation and scheduling are separate.** The card matrix is the source of
truth for remaining work. It has no subphases, scheduling or capacity.
Allocating work to subphases happens only in Capacity Planning.

- Static HTML, CSS and JavaScript on GitHub Pages, with no server, database or
  build step.
- Data lives only in Trello's shared Power-Up storage. No API key or token is
  needed.
- No external dependencies besides Trello's official client library. No
  analytics or tracking.
- Light and dark theme, Dutch by default (English included).

This repository is public. It contains no project data, board or card ids, or
credentials. Test and preview data is fictional.

---

## Contents

- [Architecture](#architecture)
- [Data model](#data-model)
- [Estimates versus allocations](#estimates-versus-allocations)
- [Installation](#installation): GitHub Pages, Trello registration, capabilities
- [Configuration](#configuration)
- [Usage](#usage): card matrix, Workload Overview, Capacity Planning, CSV
- [Data storage and permissions](#data-storage-and-permissions)
- [Local development and tests](#local-development-and-tests)
- [Known limitations](#known-limitations)

---

## Architecture

```
Trello ──loads──▶ index.html + js/connector.js        (iframe connector: registers capabilities)
          │
          ├─ card-back-section ─▶ section.html          Workload Matrix (js/section.js)
          │                       card-export.html      card CSV popup (js/card-export.js)
          ├─ card-badges ───────▶ one badge, e.g. "27 u resterend"
          ├─ board-buttons ─────▶ board.html (fullscreen modal, 2 tabs)
          │                         js/board.js         loading, tabs, shared context
          │                         js/overview.js      Workload Overview
          │                         js/planning.js      Capacity Planning + allocation editor
          │                         js/charts.js        dependency-free bar charts
          └─ show-settings ─────▶ settings-popup.html ─▶ settings.html (js/settings.js)

Pure logic (no DOM, no Trello – unit tested):
  js/model.js        config + card data, input parsing, ops, card totals, badge
  js/board-model.js  label recognition, filters, aggregation, allocation status, capacity
  js/csv.js          CSV builders
Infrastructure:
  js/store.js        Trello storage: delta ops, conflict detection, read-back, board loading
  js/ui.js           DOM helpers (textContent only), multi-select, tooltip, export panel
  js/i18n.js, js/locales/{nl,en}.js
```

The structure, coding conventions, CSP, storage approach and test setup follow
the existing *Progress Matrix* Power-Up.

**Trello feasibility (verified in the official docs).** The board views read
all visible (non-archived) cards with `t.cards(...)`, and each card's data with
`t.get(<cardId>, 'shared', 'wmd')`. The Capacity Planning view writes
allocations with `t.set(<cardId>, …)`. The client library supports both for
any card on the current board, so **no REST API authorisation is needed**.
Labels, lists and custom fields also come from the client library. See
[docs/storage-and-security.md](docs/storage-and-security.md#1-verified-trello-capabilities).

## Data model

| Scope (shared) | Key | Content |
|---|---|---|
| board | `wmc` | configuration (people, stages, subphases, label mapping, hours/day, sources, lists, language) **+** available capacity `cap` |
| card | `wmd` | `e`: workload estimates · `a`: scheduling allocations (separately versioned) |

- People (`p…`), development stages (`s…`) and subphases (`f…`) have **stable
  ids**. Data refers to ids, never to names or positions, so renaming and
  reordering never lose data.
- Estimates are **sparse**. A missing cell means *no estimate yet*, `0` means
  *no work remains*, and `"na"` means *explicitly not applicable*.
- Totals are never stored, only calculated.
- Removing a person, stage or subphase is a **soft delete**. Its data is kept
  and it can be restored.

Full details, examples and limits are in
[docs/storage-and-security.md](docs/storage-and-security.md).

## Estimates versus allocations

| | Workload estimate | Scheduling allocation |
|---|---|---|
| Question | *How many person-hours remain?* | *In which subphase will they be done?* |
| Granularity | person × development stage | person × project subphase |
| Edited in | card matrix (back of card) | Capacity Planning only |
| Stored in | card `wmd.e` | card `wmd.a` (own version) |

Allocation rules:

- A card with **exactly one** recognised work label (e.g. `Werk 3.3`) is
  allocated to that subphase **automatically**.
- A card with **several** work labels counts as **unallocated** until a user
  distributes each person's hours in the allocation editor. Hours are never
  copied to every subphase, and never split equally unless the user clicks
  *Gelijk verdelen* and saves.
- A card **without** a work label is **unallocated**.
- If an estimate changes after allocating, the allocation is flagged
  (*Schatting gewijzigd*) and never adjusted automatically. If more is
  allocated than remains, it is flagged as a *Conflict*.
- If a work label is removed, the allocation is kept and flagged (*Label
  verwijderd*). Nothing is deleted because of label changes.
- The allocated total per person can never be saved above the remaining
  estimate.

## Installation

### 1. Publish on GitHub Pages

1. Push this repository to GitHub (`trello-workload-matrix`).
2. **Settings → Pages → Build and deployment → Deploy from a branch**: branch
   `main`, folder `/ (root)`, then save.
3. After a minute the Power-Up is served at
   `https://<github-user>.github.io/trello-workload-matrix/`.

`.nojekyll` makes GitHub Pages serve the files as they are. There is no build
step.

### 2. Register the Power-Up in Trello

1. Open <https://trello.com/power-ups/admin>, choose the Workspace and click
   **New**.
2. Name: *MIM Workload Matrix*. **Iframe connector URL**:
   `https://<github-user>.github.io/trello-workload-matrix/`
3. On the **Capabilities** tab, enable exactly these four:
   - `board-buttons`: *Werklastoverzicht* and *Capaciteitsplanning*
   - `card-back-section`: the matrix on the card
   - `card-badges`: the single badge on the front of the card
   - `show-settings`: board settings
4. No API key, OAuth or other authorisation is needed.

### 3. Add it to a board

> Test on a **copy or test board first**. Do not enable it on a production
> board before you have checked the configuration.

1. Board → **Power-Ups** → **Custom** → add *MIM Workload Matrix*.
2. Power-Up settings (gear icon) → **Instellingen openen**. Check people,
   stages, subphases and label mapping, then click **Opslaan**.

## Configuration

Board settings are for admins only (see [permissions](#data-storage-and-permissions)):

| Setting | Default | Notes |
|---|---|---|
| People and external parties | Edgar, Marcel, Kevin, Extern (external) | rename, reorder, add, mark external, remove (soft) |
| Development stages | Brainstorm, Ontwerp, Ontwerp Review, Productie, Productie Review | columns of the card matrix |
| Project subphases | 3.2, 3.3, 3.4, 4.1, 4.2 | with start/end dates (working days are shown in planning) |
| Label mapping | automatic: label `Werk <subphase>` | or pick explicit Trello labels per subphase |
| Work label prefix | `Werk` | used for automatic recognition |
| Hours per working day | 8 | reference only – capacity is never derived from it |
| External parties in capacity | off | external workload is shown separately |
| Responsible | card members | or a custom field (list/text) |
| Delivery subphase | work labels | or a custom field (list/text) |
| Task cards | all lists | or only selected lists |
| Language | Nederlands | English available |

Safety:

- Before saving, the settings screen scans the board. It warns when the change
  would leave estimates or allocations without a valid reference, or would
  break a label link. You must confirm with *Toch opslaan*.
- Removing an item shows how many estimates or allocations use it. The data is
  kept, and the item can be restored under *Verwijderde items*.
- The storage size is shown, and saving above Trello's limit is refused.
- If someone else saved in the meantime, the save is refused. Reopen the
  settings and try again.

## Usage

### Workload Matrix (back of the card)

- Type the estimated **remaining** hours per person and stage. `1,5` and `1.5`
  both work. Values from fractions of an hour to hundreds of hours are
  accepted, with two decimals.
- **Empty** = no estimate yet. **0** = no work remains. **`-`** (or `nvt`) =
  not applicable. Empty is never saved as 0.
- Keyboard:
  - **Enter** / **↓**: next row. **Shift+Enter** / **↑**: previous row.
  - **← / →** at the edge of the text: previous or next column. **Tab** also
    works.
  - **Alt+↑ / Alt+↓**: ±0.25 h. **Alt+Shift+↑/↓**: ±1 h.
  - **Esc**: undo the current cell.
- Totals per person, per stage, internal, external and overall are calculated
  automatically. While cells are still empty, the card is **incomplete**: empty
  cells are highlighted and totals show as **≥ known hours**.
- Two small buttons below the matrix fill **only the empty cells** in one
  click. They are saved immediately:
  - *Lege cellen → 0*: no work remains.
  - *Lege cellen → n.v.t.*: not applicable.

  Numbers, explicit zeros and n.v.t. are never overwritten. The ∅ button in a
  row marks just that person's empty cells as n.v.t.
- Changes are saved when you leave the matrix, after a short pause, or when
  the card is closed. The status line shows *Opslaan… / Opgeslagen*, any
  error, and conflicts with other users' changes.
- **CSV** (section header): exports the card's detailed workload.

**Badge** on the front of the card (only one):

| Badge | Meaning |
|---|---|
| `27 u resterend` | complete estimate |
| `≥ 12 u resterend` (yellow) | incomplete: the known part |
| `0 u resterend` (green) | complete, nothing remains |
| `Geen schatting` (grey) | no estimate yet |

### Workload Overview (board button *Werklastoverzicht*)

- **Filters:** list, labels (multi-select with **OR / AND**), person,
  responsible, delivery subphase, development stage, internal/external, and
  estimate status. Filters are remembered per board in your browser.
- **Label filters:** a card matching several selected labels is counted
  **once**. The total is the full remaining workload of the matching cards. It
  is *not* necessarily the workload scheduled in that subphase, and a notice
  says so. Use Capacity Planning for scheduled workload.
- **Tiles:** total, internal and external remaining hours, the number of cards,
  cards without an estimate and incomplete cards.
- **Matrix:** remaining hours per person × development stage, with totals.
- **Charts:** per person (stacked by stage) and per stage (stacked by person),
  with hover tooltips.
- **Tasks:** per-card breakdown with status, and links that open the card.
- **Lists:** *Kaarten zonder schatting* and *Kaarten met onvolledige schatting*.
- **CSV exporteren:** detailed rows (card × person × stage) for the current
  filters.

### Capacity Planning (board button *Capaciteitsplanning*)

1. **Planned remaining hours** per person × subphase, plus a *Niet toegewezen*
   column, internal and external subtotals and totals. ⚠ marks cells with
   allocations that need attention. **Click a cell** to drill down to the
   contributing cards, with links and an *Toewijzen* button for each.
2. **Available capacity:** enter, per internal person and subphase, the hours
   still available, taking holidays, other projects and part-time work into
   account. Empty = not configured. The working days × hours/day of each
   subphase are shown as a reference only.
3. **Capacity balance:** available capacity, planned workload, hours left or
   short, and the percentage used. Overloaded people and subphases are
   highlighted. Without configured capacity, the workload is shown with no
   shortage reported. External workload and unallocated workload are reported
   separately, so they are not overlooked.
4. **Tasks and allocation:** cards that need attention (or all cards), with
   status: *Automatisch, Toegewezen, Verdeling nodig, Geen werklabel, Deels
   toegewezen, Schatting gewijzigd, Label verwijderd, Conflict*.
5. **Allocation editor** (*Toewijzen*): per person, distribute the remaining
   hours over the card's work-label subphases, or move hours between them.
   Helpers: *Gelijk verdelen*, *Rest naar…*, *Bevestigen* (accept a changed
   estimate), *Wissen* (back to automatic or unallocated). Totals above the
   estimate cannot be saved.
6. **CSV exporteren:** allocation rows, unallocated rows and capacity rows
   (column *Soort record*), with estimate, allocation, capacity and balance,
   for the current filters.

### CSV format

- Dutch: `;` separator and decimal comma. English: `,` and decimal point.
  UTF-8 with BOM, so Excel opens it directly.
- Estimate exports have one row per card × person × stage. A missing estimate
  is an empty cell marked `ontbreekt`; n/a is empty and marked `n.v.t.`.
- Planning exports have the record types `toewijzing`, `niet toegewezen` and
  `capaciteit`, so estimates and allocations stay distinguishable.
- If the browser blocks the download inside Trello, use **Kopiëren** and paste
  the data into a spreadsheet.

## Data storage and permissions

- All data is in Trello shared Power-Up storage. Everyone who can see the board
  can see it, and through Trello's REST API anyone with read access can read it
  too. **Use private boards.**
- Members **without write access** can view everything but cannot edit.
- *Admins only* for settings is enforced in the interface. Trello itself lets
  any member with write access write shared Power-Up data, so board members are
  trusted.
- Capacity and allocations can be edited by every member with write access.
- Concurrent edits: another user's change is **never silently overwritten**.
  Conflicting edits are refused with a message, and the current values are
  shown.
- The pages make no network requests besides their own files and Trello's
  client library, which is enforced by a Content-Security-Policy.

Details: [docs/storage-and-security.md](docs/storage-and-security.md).

## Local development and tests

No build step. Open the files in a browser:

- **Unit tests:** `tests/index.html`, which covers model, aggregation,
  allocation, capacity, CSV and storage (against an in-memory Trello mock,
  including concurrent writes and failures).
- **UI tests:** `tests/ui.html` drives the card matrix: typing, keyboard
  navigation, invalid input, saving and conflicts.
- Headless:

  ```sh
  chrome --headless=new --allow-file-access-from-files --virtual-time-budget=20000 --dump-dom tests/index.html | grep 'id="summary"'
  chrome --headless=new --allow-file-access-from-files --virtual-time-budget=20000 --dump-dom tests/ui.html    | grep 'id="summary"'
  ```

  Look for `RESULT: n/n passed`.
- **Previews with fictional data** (never contact Trello):
  - `tests/preview-section.html` (`?card=1..7`)
  - `tests/preview-board.html` (`?tab=overview|planning`)
  - `tests/preview-settings.html`
  - `tests/preview-card-export.html`

  Options: `?theme=dark`, `?lang=en`, `?readonly=1`.
- After adding translation keys, run `sh tests/update-used-keys.sh`. A test
  checks that every key used in the code exists, and that all languages have
  the same keys.

## Known limitations

- **Storage:** 4096 characters per card and per board (Trello). This covers the
  default setup with a wide margin. Many people or subphases with long names
  can reach the board limit, and the settings screen shows the size.
- **Concurrency:** Trello storage is not atomic. Lost updates are detected in
  almost all cases, but a write in the same few milliseconds can't be fully
  excluded (see the docs).
- **Board loading:** shared data of other cards is read one card at a time (6
  in parallel), so large boards take a few seconds. The board views reload
  automatically after board changes, but not while you are editing.
- **Archived cards** are not included, because Trello's client library only
  returns visible cards.
- **Card-back reload:** Trello reloads the card section after every save. The
  matrix therefore saves when you leave it or pause, rather than on every
  keystroke.
- **Downloads** may be blocked inside Trello's iframes in some browsers. The
  export panel always offers *Kopiëren* as a fallback.
- **Custom fields** must be of type list or text to be used as the source of
  responsibility or delivery subphase.
- **Allocations** are per person and subphase, not per development stage (by
  design for v1.0).
- **Inter** is used when installed on the device. No web fonts are loaded from
  third parties.
- Disabling the Power-Up on a board may delete its data. Export CSVs first if
  you need a record.

## Licence

MIT – see [LICENSE](LICENSE).
