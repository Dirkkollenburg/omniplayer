# Omniplayer

Een webapp om audiobestanden per categorie als knoppen af te spelen. Klik op een knop om een fragment te starten, klik nog eens om te stoppen. Daarnaast een Spotify-zoekfunctie die 30 seconden van een liedje afspeelt vanaf een startpunt dat je zelf kiest.

Live: https://top2000omniplayer.netlify.app/

## Structuur

- `site/`: de website (HTML, CSS, JavaScript). Dit is de enige map die Netlify publiceert.
  - `index.html`: de opbouw van de pagina
  - `style.css`: de stijl
  - `app.js`: fragmenten, categorieën, golfvormen
  - `spotify.js`: Spotify-zoeken, inloggen en afspelen
- `netlify.toml`: Netlify-instellingen. Publiceert de map `site`.
- `.claude/`: lokale AI-instellingen. Staat niet in de repository.

## Lokaal bekijken

Open `site/index.html` in je browser. Er is geen build-stap nodig.

De Spotify-functie werkt alleen op de live URL, omdat de redirect URI in het Spotify-dashboard daarop is ingesteld. Het Client ID staat in `site/spotify.js`. Dat is bewust openbaar; er staan geen geheimen in de repository.

## Aanpassen op een andere computer

Je hebt nodig: Git en een GitHub-account met toegang tot deze repository.

1. Haal de repository op:

   ```powershell
   git clone https://github.com/Dirkkollenburg/omniplayer.git
   ```

2. Maak je wijzigingen in de map `site/`.

3. Zet ze terug op GitHub:

   ```powershell
   git add site
   git commit -m "Korte beschrijving van de wijziging"
   git push
   ```

4. Netlify publiceert de nieuwe versie automatisch, meestal binnen een minuut of twee.

## Publiceren op Netlify (eerste keer)

1. Zet deze map op GitHub.
2. Koppel de repository in Netlify (Add new site → Import an existing project).
3. Netlify leest `netlify.toml` en publiceert de map `site`.

## Let op

- Spotify vereist een Spotify Premium-account voor het afspelen.
- Privacy-extensies zoals Privacy Badger kunnen de Spotify-speler blokkeren. Zet die voor deze site uit als het niet werkt.
- Startpunten van Spotify-liedjes en fragmenten worden nu alleen in de browser bewaard. Op een andere computer zijn ze dus niet zichtbaar, totdat er een opslagdienst is toegevoegd.
