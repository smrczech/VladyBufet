# VladyBufet – webová verze (PWA)

Stejná aplikace jako Android verze, ale jako webová stránka. Funguje na iPhonu i Androidu
a přes **Přidat na plochu** vypadá jako normální aplikace. Používá stejný backend
(Apps Script) beze změn.

Statické soubory bez build kroku – stačí nahrát obsah složky `web/` na libovolný
HTTPS hosting.

```
index.html, css/, js/     aplikace
js/config.js              výchozí URL backendu a token (necommituje se, vzor: config.example.js)
manifest.webmanifest, sw.js, icons/   PWA (instalace na plochu, spuštění bez signálu)
tools/dev-server.mjs      lokální server + mock backend pro vývoj
tools/make-icons.mjs      generátor PNG ikon
test/                     unit testy (node --test)
```

## Konfigurace

`js/config.js` obsahuje výchozí URL webové aplikace Apps Script. **Token v něm záměrně
není** – soubor je na hostingu čitelný pro každého, kdo zná adresu aplikace:

```js
export default {
  url: 'https://script.google.com/macros/s/…/exec',
  token: '',
};
```

Token pošli kolegům zvlášť (chat, mail). Při prvním spuštění aplikace ukáže „Chybí token“
→ **Otevřít nastavení** → vložit token → **Otestovat spojení** → **Uložit**. Token se uloží
v prohlížeči / v aplikaci na ploše a příště už se nezadává.

Token by v `config.js` mohl být jen tehdy, když je web za přihlášením (např. Cloudflare
Access) nebo na neveřejném firemním serveru.

## Hosting

Potřeba je **HTTPS** (bez něj nefunguje instalace na plochu ani service worker). Možnosti:

- **Netlify Drop** (<https://app.netlify.com/drop>) – přetáhnout složku `web/` do prohlížeče,
  dostaneš adresu typu `https://nahodne-jmeno.netlify.app`. Zdarma, bez repozitáře; aby
  web zůstal trvale, je potřeba se přihlásit (bezplatný účet) a web si ponechat.
  Aktualizace = v přehledu webu (Deploys) přetáhnout složku znovu.
- **GitHub Pages** – zdarma z veřejného repozitáře. Workflow
  [`.github/workflows/pages.yml`](../.github/workflows/pages.yml) při každém pushi do `main`
  spustí testy a nasadí složku `web/` (v nastavení repozitáře: *Settings → Pages →
  Source: GitHub Actions*). Adresa: `https://<uživatel>.github.io/<repozitář>/`.
- **Firemní / vlastní webový server** – nahrát obsah `web/` do libovolné složky.

Aktualizace: service worker při každém otevření aplikace ověří soubory na serveru, takže
nová verze se projeví hned po nasazení – v telefonu stačí aplikaci úplně zavřít a znovu
otevřít. `VERSION` v `sw.js` zvyš jen při změně samotného `sw.js` nebo seznamu `SHELL`.
Ikona a název na ploše se mění jen novou instalací (na iPhonu odebrat a přidat znovu).

## Instalace do telefonu

- **iPhone:** otevřít adresu v **Safari** → tlačítko Sdílet → **Přidat na plochu**.
  Aplikace z plochy má na iPhonu vlastní úložiště oddělené od Safari – nastavení
  (token, oblíbená osoba) zadané v Safari se do ní nepřenese, je potřeba ho zadat
  v aplikaci z plochy.
- **Android:** otevřít v Chrome → menu ⋮ → **Instalovat aplikaci** / **Přidat na plochu**.

## Rozdíly proti Android aplikaci

- Haptická odezva funguje jen na Androidu (Safari na iPhonu vibraci z webu nepodporuje).
- Data z tabulky potřebují připojení; bez signálu se otevře jen aplikace s chybovou hláškou.

Jinak je chování stejné: listování šipkami i swipem (dokola), hvězdička pro oblíbenou
osobu, řazení položek jen při načtení / přepnutí osoby, optimistické +/− se sloučením
rychlých kliků (0,5 s) a frontou požadavků, vrácení změny a „Zkusit znovu“ při chybě,
dlouhý stisk na čísle u kasičky, pull-to-refresh a obnova při návratu do aplikace.

## Vývoj

```powershell
cd web; node tools/dev-server.mjs
```

Aplikace poběží na <http://localhost:8080/> se skutečným backendem z `config.js`.

S mock backendem (data v paměti, nic se nezapisuje do tabulky):

```powershell
cd web; node tools/dev-server.mjs --mock data.json --delay 700
```

`data.json` = uložená odpověď `GET …/exec?action=state&token=…`. V aplikaci pak
v Nastavení zadej URL `http://localhost:8080/mock/exec` a token `dev`.

Testy (Node 20+):

```powershell
cd web; npm test
```
