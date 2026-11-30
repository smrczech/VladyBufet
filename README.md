# VladyBufet

Android aplikace pro zapisování odebraného zboží z bufetu do sdílené Google tabulky.
Na hlavní obrazovce je jméno osoby a seznam zboží s tlačítky **+** / **−**, která
v tabulce přičtou nebo odečtou 1 kus. Mezi osobami se listuje šipkami nebo swipem,
hvězdičkou se označí oblíbená osoba, která se po spuštění zobrazí jako první.

```
apps-script/     backend (Google Apps Script Web App) + testy parsování
app/             Android aplikace (Kotlin, Jetpack Compose, Material 3)
web/             webová verze (PWA) pro iPhone i Android – viz web/README.md
```

## 1. Nasazení backendu

Postup je v [apps-script/README.md](apps-script/README.md) (včetně JSON kontraktu). Ve zkratce:

1. Tabulka → **Rozšíření → Apps Script** → vložit [`apps-script/Code.gs`](apps-script/Code.gs).
2. **Nastavení projektu → Vlastnosti skriptu**: `TOKEN` = náhodný řetězec.
3. **Nasadit → Nové nasazení → Webová aplikace**, *Spouštět jako: Já*, *Kdo má přístup: Kdokoli*.
4. Zkopírovat URL webové aplikace (končí na `/exec`).

## 2. Nastavení URL a tokenu

Jsou dvě možnosti, lze je kombinovat:

- **Výchozí hodnoty v APK** (pro rozeslání kolegům) – do `local.properties` v kořeni
  projektu (soubor se necommituje):

  ```properties
  sdk.dir=C\:\\Users\\…\\AppData\\Local\\Android\\Sdk
  bufet.backendUrl=https://script.google.com/macros/s/…/exec
  bufet.token=TVUJ_TOKEN
  ```

  Hodnoty se při sestavení zapíšou do `BuildConfig.DEFAULT_BACKEND_URL` / `DEFAULT_TOKEN`.

- **V aplikaci**: ikona ozubeného kola → *Nastavení* → URL a token → *Otestovat spojení* → *Uložit*.
  Uložené hodnoty mají přednost před výchozími z APK.

> Token je v APK čitelný – chrání jen proti náhodnému zápisu cizími lidmi, ne proti
> někomu, kdo APK dostane. Stejně tak tabulka je sdílená „kdokoli s odkazem může upravovat“.

## 3. Sestavení

Potřeba je **JDK 17+** a **Android SDK** (platforma Android 37.2 – chybějící balíčky si
Gradle stáhne sám, pokud jsou odsouhlasené licence SDK). Projekt používá Gradle 9.9,
AGP 9.5 (s vestavěným Kotlinem 2.4), compileSdk 37.2 a targetSdk 37. Nejjednodušší je
otevřít projekt v aktuálním Android Studiu. Z příkazové řádky:

```powershell
$env:JAVA_HOME = 'C:\cesta\k\jdk-17'
```

```powershell
.\gradlew.bat assembleDebug
```

APK vznikne v `app/build/outputs/apk/debug/app-debug.apk`.

Unit testy:

```powershell
.\gradlew.bat testDebugUnitTest
```

```powershell
cd apps-script; npm test
```

(Druhý příkaz potřebuje Node 18+, testuje parsování listu a výběr aktivního listu v `Code.gs`.)

## 4. Instalace APK (sideload)

- Přes kabel: `adb install -r app/build/outputs/apk/debug/app-debug.apk`
- Nebo poslat `app-debug.apk` do telefonu (e-mail, Drive, chat), otevřít ho
  a povolit instalaci z neznámých zdrojů pro aplikaci, ze které se otevírá.

Debug APK je podepsané debug klíčem, takže novější verze půjde nainstalovat přes
starou jen ze stejného počítače (stejný `~/.android/debug.keystore`). Při
rozesílání z jiného stroje je potřeba starou verzi nejdřív odinstalovat.

## Jak aplikace funguje

- **Aktivní list** = list s nejnovějším názvem `<měsíc> <rr>` (např. `listopad 26`),
  vybírá ho backend. Osoby i položky se čtou dynamicky z hlavičky listu.
- **Řazení položek**: nejdřív položky, které má osoba vyplněné (sestupně podle počtu),
  pak ostatní v pořadí tabulky. Pořadí se přepočítá jen při načtení dat nebo přepnutí
  osoby, takže položky neskáčou pod prstem.
- **+ / −**: počet se změní hned (optimisticky), změny na stejné položce se během 0,5 s
  sečtou a pošlou jako jedna delta, požadavky jdou sekvenčně. Server přičítá deltu
  atomicky pod zámkem a vrátí novou hodnotu (včetně souběžných změn ostatních).
  Při chybě se změna vrátí a ukáže se Snackbar se „Zkusit znovu“.
- **Kasička** (položka za 1 Kč): dlouhý stisk na čísle otevře dialog pro zadání částky.
- **Obnova dat**: stažením dolů (pull-to-refresh) a automaticky při návratu do aplikace.
- Oblíbená osoba, URL a token se ukládají lokálně (DataStore).
