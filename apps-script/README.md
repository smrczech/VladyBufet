# VladyBufet – backend (Google Apps Script)

Aplikace nezapisuje do tabulky přímo přes Sheets API (to by vyžadovalo OAuth nebo
service account). Místo toho volá malou webovou aplikaci v Apps Scriptu, která je
navázaná na tabulku a běží pod účtem toho, kdo ji nasadil.

## Nasazení

1. Otevři tabulku bufetu (jako její vlastník).
2. **Rozšíření → Apps Script.**
3. Obsah souboru `Code.gs` v editoru nahraď obsahem [`Code.gs`](Code.gs) a ulož (Ctrl+S).
4. **Nastavení projektu** (ozubené kolo vlevo) → **Vlastnosti skriptu** → **Přidat vlastnost skriptu**:
   - Vlastnost: `TOKEN`
   - Hodnota: náhodný řetězec, např. vygenerovaný příkazem
     `[guid]::NewGuid().ToString('N')` v PowerShellu.
   Bez nastaveného tokenu backend odmítne všechny požadavky (`CONFIG`).
5. **Nasadit → Nové nasazení** → typ **Webová aplikace**:
   - Popis: libovolný (např. `bufet v1`)
   - **Spouštět jako: Já**
   - **Kdo má přístup: Kdokoli**
6. Klikni na **Nasadit**, při prvním nasazení povol přístup ke svému účtu
   (Google upozorní, že aplikace není ověřená → *Rozšířené* → *Přejít na …*).
7. Zkopíruj **URL webové aplikace** (končí na `/exec`) a vlož ji do Android aplikace
   (Nastavení) nebo do `local.properties` jako `bufet.backendUrl` – viz hlavní README.

Ověření v prohlížeči: `https://script.google.com/macros/s/…/exec?action=state&token=TVUJ_TOKEN`
musí vrátit JSON s `"ok":true`.

### Aktualizace kódu

Po změně `Code.gs`: **Nasadit → Spravovat nasazení → ✏️ (upravit) → Verze: Nová verze → Nasadit.**
URL zůstane stejná. („Nové nasazení“ by vytvořilo novou URL.)

## JSON kontrakt

Všechny odpovědi mají HTTP 200 a pole `ok`. Token se posílá v query parametru `token`.

### `GET ?action=state&token=…`

Načte aktivní list = list s nejnovějším názvem `<měsíc> <rr>` (např. `listopad 26`);
když žádný název nevyhovuje, první list zleva.

```json
{
  "ok": true,
  "apiVersion": 2,
  "sheetName": "listopad 26",
  "people": ["PeťaPie", "Kuba", "Staňa"],
  "items": [
    { "row": 2, "name": "Pivo, Birell, Cola, Cool", "price": 20,
      "counts": { "PeťaPie": 0, "Kuba": 16, "Staňa": 2 } },
    { "row": 3, "name": "Magnum", "price": 35,
      "counts": { "PeťaPie": 1, "Kuba": 0, "Staňa": 0 } }
  ],
  "totals": { "PeťaPie": 35, "Kuba": 320, "Staňa": 40 }
}
```

- `row` – číslo řádku v tabulce (od 1), používá se při zápisu.
- `counts` – počet kusů pro každou osobu (prázdná buňka = 0).
- `totals` – Σ cena × počet (aplikace si součet počítá i sama).
- `apiVersion` – verze API backendu; `2` = umí kontrolu souběžné změny (`expected`),
  `3` = umí platby (`months`, `setPaid`). Starší backend pole nevrací.

### `GET ?action=months&token=…`

Poslední tři měsíční listy (`<měsíc> <rr>`: aktuální měsíc a dva předchozí) s částkou a stavem
platby po osobách, nejnovější první. Starší listy se nečtou ani nekontrolují. Aplikace z toho
skládá okno „Platby“ pro oblíbenou osobu.

```json
{
  "ok": true,
  "apiVersion": 3,
  "current": "listopad 26",
  "months": [
    { "sheetName": "listopad 26", "current": true, "hasPaidRow": true, "hasConfirmedRow": true,
      "people": { "Kuba": { "total": 470, "paid": true, "confirmed": false, "locked": false } } },
    { "sheetName": "říjen 26", "current": false, "hasPaidRow": true, "hasConfirmedRow": true,
      "people": { "Kuba": { "total": 300, "paid": true, "confirmed": true, "locked": true } } }
  ]
}
```

- `total` – Σ cena × počet osoby v daném měsíci.
- `paid` / `confirmed` – řádky `zaplaceno` / `potvrzeno` (popisek ve sloupci A): `true` = Ano,
  `false` = Ne, `null` = prázdné.
- `locked` – buňka `zaplaceno` osoby je chráněná (**Data → Chránit listy a rozsahy**): celý
  list (kromě rozsahů vyjmutých z ochrany) nebo rozsah, který buňku obsahuje. Aplikace takový
  měsíc zašedí a Ano / Ne nejde změnit.

### `POST ?token=…` (tělo JSON)

```json
{ "action": "add", "sheetName": "listopad 26", "row": 3, "item": "Magnum", "person": "Kuba", "delta": 1, "expected": 0 }
```

Odpověď:

```json
{ "ok": true, "apiVersion": 2, "sheetName": "listopad 26", "row": 3, "item": "Magnum", "person": "Kuba", "value": 1 }
```

- `delta` – celé číslo ≠ 0 (typicky +1 / −1, u kasičky libovolná částka).
- `item` – název zboží; server ověří, že na řádku `row` je pořád stejná položka
  (kdyby někdo mezitím vložil řádek, vrátí `ITEM_MISMATCH` a nic nezapíše).
- `expected` – *nepovinné*: počet, který klient v buňce čeká (co naposledy viděl).
  Když je v tabulce jiný (mezitím ho změnil někdo jiný), server nic nezapíše a vrátí
  chybu `CONFLICT` s aktuálním počtem v `error.value`. Bez `expected` se nekontroluje
  (tak to posílá Android aplikace).
- `value` – nová hodnota buňky po změně (zahrnuje i souběžné změny ostatních).

Server změnu provádí atomicky pod `LockService.getScriptLock()`: přečte aktuální
hodnotu, porovná ji s `expected` (pokud přišlo), přičte `delta` a zapíše. Výsledek nikdy neklesne pod 0; když vyjde 0,
buňka se vyprázdní. Řádky `celkem:`, `zaplaceno`, `potvrzeno` a sloupec
`suma položek` se při `add` nikdy nemění.

### `POST ?token=…` – zaplaceno Ano / Ne

```json
{ "action": "setPaid", "sheetName": "říjen 26", "person": "Kuba", "paid": true }
```

Odpověď: `{ "ok": true, "apiVersion": 3, "sheetName": "říjen 26", "person": "Kuba", "paid": true }`

Zapíše do řádku `zaplaceno` u osoby hodnotu z rozbalovacího seznamu buňky (zachová její zápis,
např. `ANO` / `NE`; bez ověření dat `Ano` / `Ne`, u zaškrtávacího políčka `true` / `false`).
Skript běží pod vlastníkem tabulky, takže by ochranu obešel – proto ji kontroluje sám
a u chráněné buňky vrátí `LOCKED`. Řádek `potvrzeno` (pro správce) se nikdy nemění.

### Chyby

```json
{ "ok": false, "error": { "code": "UNAUTHORIZED", "message": "Neplatný token." } }
{ "ok": false, "error": { "code": "CONFLICT", "message": "Počet se mezitím změnil (teď 2), změna nebyla uložena.", "value": 2 } }
```

| code | význam |
|---|---|
| `CONFIG` | na serveru chybí vlastnost `TOKEN` |
| `UNAUTHORIZED` | špatný token |
| `BAD_REQUEST` | chybějící / neplatný parametr |
| `BAD_SHEET` | list nemá v hlavičce sloupec `cena` |
| `SHEET_NOT_FOUND` | list `sheetName` neexistuje (např. mezitím přejmenovaný) |
| `ITEM_NOT_FOUND` | `row` není řádek zboží |
| `ITEM_MISMATCH` | na řádku je jiné zboží, než klient čekal |
| `PERSON_NOT_FOUND` | osoba není v hlavičce listu |
| `CONFLICT` | počet v buňce se liší od `expected` – nic se nezapsalo, aktuální počet v `value` |
| `LOCKED` | buňka `zaplaceno` je chráněná (měsíc zamčený) – nic se nezapsalo |
| `NO_PAID_ROW` | list nemá řádek `zaplaceno` |
| `BUSY` | nepodařilo se získat zámek do 10 s |
| `INTERNAL` | jiná chyba |

## Pravidla parsování listu

- Osoby = neprázdné hlavičky sloupců mezi `cena` a `suma položek` (bez sloupce
  `suma položek` všechny sloupce za `cena`).
- Položky = řádky od 2 do prvního řádku, kde je ve sloupci A `celkem`
  (bez ohledu na velikost písmen a dvojtečku). Řádky s prázdným názvem nebo bez
  číselné ceny se přeskočí.
- Řádky plateb = první řádek, jehož popisek ve sloupci A začíná `zaplaceno`, resp. `potvrzeno`
  (bez ohledu na velikost písmen). Hodnoty `Ano` / `Ne` (i `ANO`, `A`, zaškrtávací políčko).

## Testy

Čisté funkce (parsování listu, výběr listu, výpočet nové hodnoty) jsou pokryté
testy v `test/`. Spuštění (Node 18+, bez závislostí):

```powershell
cd apps-script; npm test
```
