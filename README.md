# Omniplayer

Een webapp om audiobestanden per categorie als knoppen af te spelen. Klik op een knop om een fragment te starten, klik nog eens om te stoppen.

## Structuur

- `site/`: de website (HTML, CSS, JavaScript). Dit is de enige map die Netlify publiceert.
- `netlify.toml`: Netlify-instellingen. Publiceert de map `site`.

## Lokaal bekijken

Open `site/index.html` in je browser. Er is geen build-stap nodig.

## Publiceren op Netlify

1. Zet deze map op GitHub.
2. Koppel de repository in Netlify (Add new site → Import an existing project).
3. Netlify leest `netlify.toml` en publiceert de map `site`.

Elke push naar de hoofdbranch zet de site automatisch live.
