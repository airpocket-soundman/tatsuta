# Chromium for Tatsuta's shared browser, in its own container (no OS packages added to xangi's image).
# Tatsuta connects with TATSUTA_BROWSER_WS_ENDPOINT. Keep this version equal to playwright-core in package.json.
FROM mcr.microsoft.com/playwright:v1.64.1-noble
RUN npm install -g playwright@1.64.1
USER pwuser
CMD ["playwright", "run-server", "--host", "0.0.0.0", "--port", "3000"]
