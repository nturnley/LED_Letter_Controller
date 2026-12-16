# LED Letter Studio bridge (MCP)

Lets Claude drive the web app on your behalf: run tests, read the serial log and controller readings,
push the show. The app is a web page, so a small local program sits in between.

    Claude  --MCP/stdio-->  bridge.js mcp  --HTTP-->  bridge.js serve  <--WebSocket--  the web page

Setup

    cd tools/mcp-bridge && npm install
    claude mcp add --scope user led-letter-studio -- node "$PWD/bridge.js" mcp

Then open the app, Hardware tab, switch on **Allow Claude to drive this page**. The page connects to
`ws://127.0.0.1:8765`. (Chrome may ask once to allow access to devices on your network.) The USB port
must have been allowed once with the Connect button; afterwards Claude can reopen it without a click.

Safety

- Listens on 127.0.0.1 only; the WebSocket accepts only the app's own origins (`LED_BRIDGE_ORIGINS` adds more).
- The HTTP API needs the secret in `~/.led-letter-bridge-token` and refuses browser requests.
- There is no command that reads or sends Wi-Fi credentials; `controller_json` rejects Wi-Fi keys.
- The switch in the app is off by default and remembered per browser.

Without MCP, the same API works with curl:

    curl -s -H "x-bridge-token: $(cat ~/.led-letter-bridge-token)" -d '{"method":"get_state"}' http://127.0.0.1:8765/call
