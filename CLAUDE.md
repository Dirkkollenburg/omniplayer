# Omniplayer: projectafspraken

## Wat dit project is
Een statische webapp (HTML, CSS, JavaScript, geen build-stap) die audiobestanden per categorie als knoppen afspeelt. Daarnaast een Spotify-zoekfunctie die 30 seconden van een liedje afspeelt vanaf een startpunt dat de gebruiker kiest.

Live: https://top2000omniplayer.netlify.app/
Repository: https://github.com/Dirkkollenburg/omniplayer

## Structuur
- `site/`: de website. Alleen deze map wordt door Netlify gepubliceerd.
  - `index.html`: opbouw van de pagina
  - `style.css`: stijl (donker, blauwgrijze knoppen, amber accent, DM Serif Display voor koppen)
  - `app.js`: fragmenten, categorieën, golfvormen, afspeelstreep
  - `spotify.js`: Spotify-login (PKCE), zoeken, Web Playback SDK, 30 seconden afspelen
- `netlify.toml`: publiceert `site`. Nooit `.` publiceren, want dan wordt alles openbaar.
- `README.md`: uitleg voor de gebruiker.
- `.claude/`: lokale skills. Staat in `.gitignore`, hoort niet in de repository.

## Afspraken
- Wijzig alleen bestanden in `site/`, tenzij de gebruiker iets anders vraagt.
- Geen build-tools, frameworks of npm-pakketten toevoegen zonder overleg. Het project is bewust eenvoudig gehouden.
- Geen geheimen in de repository. Het Spotify Client ID mag in `site/spotify.js` staan, het Client Secret niet. Spotify-tokens worden alleen in de browser bewaard.
- `.env`-bestanden horen niet in Git. Supabase-sleutels die later komen, gaan daar in.
- Taal van de UI en teksten: Nederlands.
- Toegankelijkheid: knoppen moeten een label hebben, focus moet zichtbaar zijn, en "verminder beweging" moet worden gerespecteerd.

## Spotify
- Vereist Spotify Premium voor afspelen.
- De redirect URI in het Spotify-dashboard is `https://top2000omniplayer.netlify.app/`. Inloggen werkt alleen op die URL.
- Spotify heeft het veld `product` voor apps in de Personal-tier verwijderd. Gebruik dat niet voor controles.
- Spotify heeft geen audio-analyse of golfvormen voor nieuwe apps. Het startpunt kiest de gebruiker zelf.
- Privacy Badger kan de Spotify-speler blokkeren. Dat is een browserinstelling, geen codefout.

## Netlify en deploy
- Netlify is aan de GitHub-repository gekoppeld. Elke push naar `main` wordt automatisch gepubliceerd.
- Wijzigingen worden gecommit met een korte, Nederlandse beschrijving.
- Commit en push alleen als de gebruiker erom vraagt.

## Opslag (nog niet gebouwd)
- Nu staan fragmenten, categorieën en Spotify-startpunten alleen in de browser van één computer.
- Het plan is Supabase voor opslag en login. Voor die stap eerst afspreken met de gebruiker welke gegevens worden opgeslagen.

## Testen
- Er is geen geautomatiseerde test. Controleer wijzigingen in een browser, met name: afspelen, golfvormen, de Spotify-login en de 30 seconden.
- Syntaxcontrole: er is geen Node.js op deze pc. Laat de browser de fouten tonen via de console.
