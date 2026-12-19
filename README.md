# Omniroad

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

## Use

1. Open the Omniroad production site and enter the dashboard passphrase. Never send it or provider keys in a message.
2. Under **Provider keys**, find the provider's card and click **Add key**. Paste the key on the provider's own site first, never in a chat. **Save and test key** stores it encrypted and loads that provider's models; the card then shows how many are available in green. Use **Edit → Test / refresh models** to reload the catalog, **Enable chat** to allow calls on that connection, and **Remove connection** to delete the key. A custom service must expose `GET /models` and `POST /chat/completions` under its base URL.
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

Use a separate Vercel Hobby project, a **private** Vercel Blob store connected to that project's production environment only, and Node 22. The runtime uses the project Blob connection with OIDC. Set production secrets `OMNIROAD_ROOT` (32 random bytes, base64url without padding, 43 characters) and `OMNIROAD_PASSPHRASE` (secure random passphrase, at least 24 characters). Set `OMNIROAD_ORIGIN` to the site's canonical HTTPS origin with no trailing slash. Deploy production. Do not expose either secret to the browser, repository or logs; the backend refuses requests until credentials are configured. Keep the root backed up separately or the encrypted provider keys will have to be re-entered if it is lost. If it is compromised, rotate upstream provider credentials and the Omniroad API key, not simply the dashboard passphrase. Keep hosting account administrator access private; administrators with enough hosting privileges can deploy code that accesses stored credentials.

`npm ci && npm test` runs the local authentication, storage, routing and streaming tests with an injected upstream fixture. It does not use any real provider account or make an inference request over the internet.

## Run on your computer

Install [Node.js 22 or newer](https://nodejs.org/en/download), including npm. Download this repository as a ZIP and extract it, or clone it with Git. Open a terminal inside the project folder and run:

```sh
npm ci
npm start
```

`npm ci` is first-time setup. After that, **`npm start`** is the only command you need. Open **http://127.0.0.1:18765/** on that computer. Omniroad tries to open your browser automatically; on a computer without a desktop, open the URL it prints. For browser auto-open off, run `npm start -- --no-open`. Stop the server with `Ctrl+C`.

On the first run, open the private one-time setup URL printed in the terminal and choose a new local passphrase (14 characters minimum). Keep the passphrase somewhere safe. The setup URL is usable for 15 minutes, until the first successful setup, and only on this computer. Once set up, use the regular dashboard URL. After restarting Omniroad, unlock the dashboard once before using the API.

- In your other tools, set the **local base URL** to `http://127.0.0.1:18765/v1`. Generate a **local** `omniroad_…` key in this dashboard. The hosted and local keys/configurations are independent and do not sync.
- Provider credentials are encrypted in `~/.omniroad` using a per-profile key wrapped by the local passphrase, not saved in the source directory or uploaded to Vercel. The credentials and prompts still go directly to the providers you knowingly call. There are no analytics, remote fonts, external frontend assets, or cloud backup in local mode.
- Local mode only listens on `127.0.0.1`, so another device cannot use it. Do not tunnel it publicly. It removes Omniroad's hosted 25-per-day and 2,048-per-request caps. Providers still set their own rate, output and billing limits, and Omniroad keeps basic request/response size limits. If you omit an output limit, the provider default applies, except Anthropic gets a 4,096-token default. You can override that in the API request up to the provider's limit. The small playground intentionally uses 300 output tokens.
- Local mode uses the same supported upstream services; it is not an offline model runner. Custom upstream URLs still require trusted public HTTPS services with the compatible API. You need internet for these providers.
- Back up `~/.omniroad` if you need to move the local configuration, and keep the passphrase separately. There is no password reset service. If you forget the passphrase, stop Omniroad and move the `.omniroad` folder aside, then rerun first-time setup and re-enter your provider keys. On Windows the folder is under your user profile. Files are created with restricted permissions where supported; use the normal protection on your OS account and disk.

Example local call (after unlocking and adding a provider):

```sh
curl http://127.0.0.1:18765/v1/models -H "Authorization: Bearer $OMNIROAD_API_KEY"
```

Keep the hosted setup instructions above for the optional Vercel deployment. The running hosted Omniroad project is not changed by starting this mode.
