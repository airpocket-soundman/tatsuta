# Icons are generated while building.
#   PWA / apple-touch / notifications: the "T" in icons-src/tatsuta-t.svg
#   Browser tab: the whole body of Tatsuta, cut out of the white background of assets/tatsuta-avatar.jpg
FROM debian:bookworm-slim AS icons
RUN apt-get update && apt-get install -y --no-install-recommends imagemagick librsvg2-bin && rm -rf /var/lib/apt/lists/*
COPY assets/tatsuta-avatar.jpg icons-src/tatsuta-t.svg /tmp/
RUN mkdir /icons && cd /tmp \
 && sed 's/<g id="art">/<g id="art" transform="translate(256 256) scale(.76) translate(-256 -256)">/' tatsuta-t.svg > maskable.svg \
 && rsvg-convert -w 192 -h 192 tatsuta-t.svg -o /icons/icon-192.png \
 && rsvg-convert -w 512 -h 512 tatsuta-t.svg -o /icons/icon-512.png \
 && rsvg-convert -w 512 -h 512 maskable.svg -o /icons/maskable-512.png \
 && rsvg-convert -w 180 -h 180 tatsuta-t.svg -o /icons/apple-touch-icon.png \
 # Drop the alpha channel (iOS paints transparent pixels black).
 && for f in /icons/icon-192.png /icons/icon-512.png /icons/maskable-512.png /icons/apple-touch-icon.png; do \
      convert "$f" -background white -alpha remove -alpha off -strip "PNG24:$f" || exit 1; done \
 # The second floodfill clears the floor shadow enclosed between the legs.
 && convert tatsuta-avatar.jpg -alpha set -bordercolor '#fefefe' -border 1 -fuzz 8% -fill none \
      -floodfill +0+0 '#fefefe' -shave 1x1 -floodfill +256+466 '#fefefe' -trim +repage body.png \
 && convert -size 512x512 xc:none -fill '#3f6049' -draw 'roundrectangle 0,0 511,511 96,96' \
      \( body.png -resize 492x492 \) -gravity center -composite favicon.png \
 && convert favicon.png -resize 64x64 -strip /icons/favicon-64.png \
 && convert favicon.png -define icon:auto-resize=48,32,16 /icons/favicon.ico

# Wake word for dialogue mode: the Vosk WASM worker and the small Japanese model (both Apache-2.0).
# Pinned by checksum; nothing is placed by hand. Details in DIALOGUE.md.
FROM debian:bookworm-slim AS wake
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl unzip && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /wake /tmp/wake && cd /tmp/wake \
 && curl -fsSL --retry 3 -o vosk-browser.tgz https://registry.npmjs.org/vosk-browser/-/vosk-browser-0.0.8.tgz \
 && curl -fsSL --retry 3 -o model.zip https://alphacephei.com/vosk/models/vosk-model-small-ja-0.22.zip \
 && echo 'fd16fc7e64c935d7a79cf07c8f67d84232b6485376a59144af8a234979a9a4b4  vosk-browser.tgz' | sha256sum -c - \
 && echo 'efa092d280153a77615e9e0c7d7283e93e600de3d19d3bec686c57ef19d52eac  model.zip' | sha256sum -c - \
 # The library ships its worker as base64 and would start it from a blob: URL; serve it as a file instead.
 && tar xzf vosk-browser.tgz \
 && sed -n "s/^.*var WorkerFactory = createBase64WorkerFactory('\([^']*\)'.*$/\1/p" package/dist/vosk.js | base64 -d > /wake/vosk-worker-0.0.8.js \
 && test -s /wake/vosk-worker-0.0.8.js \
 && unzip -q model.zip \
 && tar --sort=name --mtime=2022-01-05 --owner=0 --group=0 --numeric-owner -cf - vosk-model-small-ja-0.22 | gzip -n -9 > /wake/vosk-model-small-ja-0.22.tar.gz \
 && { printf '%s\n' 'vosk-browser 0.0.8 (Apache-2.0) https://github.com/ccoreilly/vosk-browser' \
        'Vosk / Kaldi (Apache-2.0) https://github.com/alphacep/vosk-api' \
        'vosk-model-small-ja-0.22 (Apache-2.0) https://alphacephei.com/vosk/models' '' \
      && cat /usr/share/common-licenses/Apache-2.0; } > /wake/NOTICE.txt

FROM node:24.11.1-bookworm-slim
WORKDIR /app
COPY server.mjs avatars.mjs ./
COPY public ./public
COPY assets ./assets
COPY --from=icons /icons ./icons
COPY --from=wake /wake ./wake
# A new volume takes over this owner, so uploads can be written.
RUN mkdir -p /app/data/avatars && chown node:node /app/data/avatars
USER node
ENV HOST=0.0.0.0 PORT=3081 AVATAR_DIR=/app/data/avatars
EXPOSE 3081
CMD ["node", "server.mjs"]
