# Omniroad

**Live site: [omniroad.vercel.app](https://omniroad.vercel.app/)** — the hosted build, already running.

**Or run it on your own computer:** `npm start`, then open <http://127.0.0.1:18765/>. Same app, same dashboard, no hosted daily limits, and your provider keys stay on your machine (see [Run on your computer](#run-on-your-computer)).

Owner-only bring-your-own-key AI model gateway. The dashboard shows one card per provider. Open a card, paste that provider's key, and Omniroad fetches the provider's model list and namespaces every model under your own `omniroad_…` key. Keys start with chat disabled. Saving or refreshing a key fetches the model list, not a model response.

Supported providers, each with its documented base URL and model-list endpoint:

| Provider | Base URL | Models |
| --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | `GET /models` |
| Anthropic | `https://api.anthropic.com/v1` | `GET /models` (`x-api-key`) |
| Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | `GET /models` |
| OpenRouter | `https://openrouter.ai/api/v1` | `GET /models/user` |
| Groq | `https://api.groq.com/openai/v1` | `GET /models` |
| Cerebras | `https://api.cerebras.ai/v1` | `GET /models` |
| DeepSeek | `https://api.deepseek.com` | `GET /models` |
| Hugging Face | `https://router.huggingface.co/v1` | `GET /models` |
| Mistral | `https://api.mistral.ai/v1` | `GET /models` |
| NVIDIA NIM | `https://integrate.api.nvidia.com/v1` | `GET /models` |
| OpenCode Zen | `https://opencode.ai/zen/v1` | `GET /models` |
| OpenCode Go | `https://opencode.ai/zen/go/v1` | `GET /models` |
| Custom | any trusted public HTTPS base | `GET /models` |

One connection per built-in provider, so a provider's key is replaced rather than duplicated. Custom OpenAI-compatible endpoints can be added more than once, each under its own label. OpenCode Zen and OpenCode Go publish some models only on the Anthropic `/messages` or OpenAI `/responses` APIs; Omniroad speaks Chat Completions, so those models appear in the catalog but the provider rejects the call. The card for each provider says so.

## Owner account

Omniroad has one owner account per deployment. On the first visit, a one-time setup link opens **Create owner account**, where you choose an email and a password. After that the dashboard shows a normal sign-in form. The password is stored as a scrypt hash with a per-account random salt (N=32768, r=8, p=1, 64-byte output), never plaintext and never reversible, and five wrong passwords lock sign-in briefly. Signing out clears the session cookie; sessions expire after 12 hours.

The one-time link comes from the terminal in local mode and from `OMNIROAD_SETUP_TOKEN` on Vercel. It is refused once an account exists, so it cannot be replayed. To reset a forgotten password, use `npm run reset-owner` locally, or change `OMNIROAD_SETUP_TOKEN` and redeploy on Vercel; both keep provider connections and the Omniroad gateway key.

Creating the account requires ticking **I agree to the Terms of Use and the Privacy Policy**. Both documents are served by the app at `/terms` and `/privacy`, and the consent is enforced on the server: a setup request without it is refused with a 400, and the time of consent is stored with the owner account.

### Google sign-in

If `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set, the sign-in form also shows **Continue with Google**. It signs in the owner account and nothing else: Google is asked only for the email address and whether Google has verified it, and the callback signs in only when that address matches the owner email exactly. Any other Google account, and any unverified address, is sent back to the form with a message and no session. Google sign-in cannot create an account, and it cannot change the owner email.

Add `https://<your-site>/dashboard/auth/google/callback` as an authorised redirect URI on a **Web application** OAuth client in Google Cloud. The flow uses a signed, expiring `state` value checked against an HttpOnly cookie, so a callback that did not start in that browser is refused. Local mode does not offer Google sign-in, because Google will not accept a loopback redirect for a Web client; use the email and password there.

## Use

1. Open the Omniroad production site and sign in with the owner email and password you created. Never send the password or provider keys in a message. Sessions last 12 hours; **Sign out** ends one immediately.
2. Under **Provider keys**, find the provider's card and click **Add key**. Paste the key on the provider's own site first, never in a chat. **Save and test key** stores it encrypted and loads that provider's models. A pasted key is cleaned first: surrounding spaces, a trailing newline and one pair of wrapping single or double quotes are stripped, so a key copied out of a dashboard or a JSON snippet works as-is; the card then shows how many are available in green. Use **Edit → Test / refresh models** to reload the catalog, **Enable chat** to allow calls on that connection, and **Remove connection** to delete the key. A custom service must expose `GET /models` and `POST /chat/completions` under its base URL.
3. If you accept potential provider charges, enable chat for that connection. Generate the `omniroad_…` key and copy it immediately. It is displayed only once. You can rotate or revoke it without changing any upstream credentials.
4. In an OpenAI Chat Completions client, set the base URL to the exact `/v1` URL shown by the dashboard. Use a full model ID such as `label/upstream-model-id`; the label is the provider's card name (`groq/…`, `nvidia/…`, `opencode-go/…`) or your own label for a custom endpoint. `GET /v1/models` returns the catalog with `chat_supported` and `chat_enabled` flags. `POST /v1/chat/completions` supports one text choice, plus optional SSE streaming and compatible client-defined function tools. Omniroad never executes tools.

```sh
export OMNIROAD_BASE_URL='https://omniroad.vercel.app/v1'
# Read the credential from a private local file, not a shell command that prints it.
export OMNIROAD_API_KEY="$(cat "$HOME/.config/omniroad/key")"
curl "$OMNIROAD_BASE_URL/models" -H "Authorization: Bearer $OMNIROAD_API_KEY"
curl "$OMNIROAD_BASE_URL/chat/completions" \
  -H "Authorization: Bearer $OMNIROAD_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"provider/model-id","messages":[{"role":"user","content":"Say hello."}],"stream":true}'
```

The app does not implement the Anthropic Messages or OpenAI Responses endpoints or endpoints for images, embeddings, audio or video. Some of those models may still be visible in the catalog. Model discovery does not verify inference permissions or billing. Providers receive prompts and their own keys and apply their own policies. No prompts are stored by Omniroad. Use provider-side spending limits for paid keys. Omniroad caps completions at 25 attempts per UTC day and 2,048 output tokens per request. A provider can have lower limits. Use isolated project keys rather than provider admin keys.

## Deployment

Use a separate Vercel Hobby project, a **private** Vercel Blob store connected to that project's production environment only, and Node 22. The runtime uses the project Blob connection with OIDC. Set these production environment variables:

- `OMNIROAD_ROOT`: 32 random bytes, base64url without padding (43 characters). It encrypts the provider keys and signs sessions. Keep it backed up; if it is lost, every provider key has to be re-entered.
- `OMNIROAD_ORIGIN`: the site's canonical HTTPS origin, no trailing slash.
- `OMNIROAD_SETUP_TOKEN`: a random code of at least 16 characters. It authorises creating the owner account, and replacing it later.
- `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (optional): a Google OAuth **Web application** client whose authorised redirect URI is `https://<your-site>/dashboard/auth/google/callback`. Set both or neither; with neither, the Google button does not appear and the routes answer 404. These two are safe to rotate without touching provider keys.

Deploy production, then open `https://<your-site>/#setup=<OMNIROAD_SETUP_TOKEN>` once to create the owner account. That link works once: after the account exists the same code is refused, which is what stops anyone else from claiming the site. The owner password is stored as a salted scrypt hash in the private Blob store, never as plaintext or a reversible digest, and five failed sign-ins lock sign-in for 30 seconds, doubling up to 15 minutes.

**Forgot the hosted password:** change `OMNIROAD_SETUP_TOKEN` in the Vercel project to a new value, redeploy, and open `https://<your-site>/#setup=<new token>`. The setup form replaces the owner account; provider connections, their encrypted keys and the Omniroad gateway key are untouched. Anyone with the token can do this, so keep it out of chats and public places, and change it after a reset.

The dashboard state is one JSON object in the Blob store, and every write is conditional on the ETag of the version it was read from. If two actions overlap, the second is refused with a 409 "State changed. Reload and try again." instead of overwriting the first, so a concurrent save cannot drop a provider key. The store never falls back to an unconditional write; the tests in `test/store.test.mjs` cover that, including a stale write and a delete racing a save.

Do not expose `OMNIROAD_ROOT` or `OMNIROAD_SETUP_TOKEN` to the browser, the repository or logs; the backend refuses requests until it is configured. If the root is compromised, rotate upstream provider credentials and the Omniroad API key, not only the dashboard password. Keep hosting account administrator access private; administrators with enough hosting privileges can deploy code that accesses stored credentials.

`npm ci && npm test` runs the local authentication, storage, routing and streaming tests with an injected upstream fixture. It does not use any real provider account or make an inference request over the internet.

## Run on your computer

Install [Node.js 22 or newer](https://nodejs.org/en/download), including npm. Download this repository as a ZIP and extract it, or clone it with Git. Open a terminal inside the project folder and run:

```sh
npm ci
npm start
```

`npm ci` is first-time setup. After that, **`npm start`** is the only command you need. Open **http://127.0.0.1:18765/** on that computer. Omniroad tries to open your browser automatically; on a computer without a desktop, open the URL it prints. For browser auto-open off, run `npm start -- --no-open`. Stop the server with `Ctrl+C`.

On the first run, open the private one-time setup URL printed in the terminal and create your owner account: an email address and a password of at least 10 characters. The setup URL is usable for 15 minutes, once, and only on this computer. After that, open the normal dashboard URL and sign in. Sessions last 12 hours, and **Sign out** ends one immediately. The `/v1` API needs only your `omniroad_...` key, so a restarted Omniroad serves API calls without a dashboard sign-in.

**Forgot the local password:** run `npm run reset-owner` in the project folder, then `npm start` again and open the fresh setup link it prints. The reset removes only the owner account: your provider connections, their encrypted keys and your `omniroad_...` key are kept, and existing sessions end.

- In your other tools, set the **local base URL** to `http://127.0.0.1:18765/v1`. Generate a **local** `omniroad_…` key in this dashboard. The hosted and local keys/configurations are independent and do not sync.
- Provider credentials are encrypted in `~/.omniroad`, not in the source directory and never uploaded to Vercel. The encryption key lives beside them in `~/.omniroad` (`key.bin` and `seed.enc`, both mode 0600) so that resetting the owner account cannot destroy your saved provider keys. That means the local password protects dashboard and API access, while the stored keys are protected by your OS account's file permissions; use full-disk encryption and a locked screen if that matters to you. The credentials and prompts still go directly to the providers you knowingly call. There are no analytics, remote fonts, external frontend assets, or cloud backup in local mode.
- Local mode only listens on `127.0.0.1`, so another device cannot use it. Do not tunnel it publicly. It removes Omniroad's hosted 25-per-day and 2,048-per-request caps. Providers still set their own rate, output and billing limits, and Omniroad keeps basic request/response size limits. If you omit an output limit, the provider default applies, except Anthropic gets a 4,096-token default. You can override that in the API request up to the provider's limit. The small playground intentionally uses 300 output tokens.
- Local mode uses the same supported upstream services; it is not an offline model runner. Custom upstream URLs still require trusted public HTTPS services with the compatible API. You need internet for these providers.
- Back up `~/.omniroad` if you need to move the local configuration. `npm run reset-owner` is the password reset; there is no email reset service. If you also want to start completely over, stop Omniroad and move the `.omniroad` folder aside, then rerun first-time setup and re-enter your provider keys. On Windows the folder is under your user profile. Files are created with restricted permissions where supported; use the normal protection on your OS account and disk.

Example local call (after unlocking and adding a provider):

```sh
curl http://127.0.0.1:18765/v1/models -H "Authorization: Bearer $OMNIROAD_API_KEY"
```

Keep the hosted setup instructions above for the optional Vercel deployment. The running hosted Omniroad project is not changed by starting this mode.
