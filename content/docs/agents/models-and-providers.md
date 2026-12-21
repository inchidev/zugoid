---
title: Models and Providers
description: Connect OpenRouter, Claude, Google Gemini, ChatGPT or Workers AI to your Zugoid Server, choose a default model and assign models to AI functions.
order: 2
---

Agents need a model to reply. You connect model **Providers** in **Server settings → Models**. API keys are stored on your Server, encrypted with its `AUTH_SECRET`, and are never shown to Members or sent to the browser.

The Owner manages Server Providers and defaults. Members with **Use agents** see the same page but can only connect their own ChatGPT plan; they see which models are available, never the credentials.

## Supported Providers

| Provider | How it connects | Who can add it |
| --- | --- | --- |
| OpenRouter | API key. Hundreds of models with one key. | Owner |
| Claude | Anthropic API key. | Owner |
| Google Gemini | Google AI Studio API key. | Owner |
| ChatGPT / Codex | **Continue with ChatGPT** sign-in with your ChatGPT plan. | Owner, or any Member with **Use agents** for their own plan |
| Workers AI | Comes with a Cloudflare Server's deployment, billed to its Cloudflare account. | Listed automatically; the Owner can turn it off |

Claude Pro or Max subscriptions cannot be used: the Claude Provider needs an Anthropic API key.

## Add an API key Provider

1. Open **Server settings → Models**. The Owner sees the **Providers** and **Defaults** tabs.
2. Select **Add provider** and choose **OpenRouter**, **Claude** or **Google Gemini**.
3. Optionally change the **Connection name**, for example to tell a work account from a personal one. You can add several connections of the same Provider.
4. Paste the **API key**.
5. In **Models**, use **Add a model…** to pick models from the Provider's catalog. Each model shows what it accepts (text, images, audio, video, files) and whether it reasons.
6. Keep **Available to agents** on and select **Save**.

![The Add provider form in Server settings → Models with the OpenRouter, Claude and ChatGPT / Codex cards, the API key field and the Models picker](screenshot:agents-add-provider "Add a model Provider")

To change a key later, open the connection and paste a new one. Leaving **API key** empty keeps the saved key. **Remove connection** deletes it.

Models listed for a connection appear in Agent and conversation model pickers. Models without tool support are offered to AI functions only.

> [!TIP]
> Models chosen before Zugoid recorded model capabilities may show none. Open the Provider and select **Save** once to refresh them.

### Context window and answer limit

Each chosen model shows the context window and answer limit an Agent's Run will use, and where each comes from: **reported by the provider**, **set by you**, **from Pi's catalog** or **default** (128,000 and 8,192 tokens). A Run uses at most 200,000 tokens of window and 32,000 for an answer, and at most a quarter of the window for an answer.

When the provider did not report a limit, for example for a private model, select **Set limits** beside it and enter the window or answer limit in tokens, then **Save**. What a provider reported is always used as reported. The model that comes with the deployment, an OpenAI-compatible endpoint set by the operator, has the same **Set limits** under its entry at the top of the list; those figures apply only while the deployment uses that model.

### Exa web search

An Exa key is the other way to search. Enter it in **Server settings → Integrations → Web search**. It takes precedence over OpenRouter.

### OpenRouter web search

An OpenRouter connection has a **Web search** switch. It lets Agents with **Research the web** search through OpenRouter. Additional OpenRouter charges apply. To use it, assign a model that supports tool calls to the **Web search** AI function (see below). If a previously assigned model is marked **Unavailable**, choose one that supports tool calls.

### X Search

In **Server settings → Integrations → X Search**, the Owner can save an xAI API key. With **Research the web** for both the Agent and the person asking, an Agent on any supported model can search public X posts and threads. Ask for a topic, an account, a date range or a particular post. The Agent gets source links with the results. xAI bills the account that owns the key for the search.

### Threads Search

The Owner can connect a Threads account in **Server settings → Integrations → Threads Search**. Create a Meta app with the Threads use case and register the OAuth redirect URL shown in settings. Enter the Threads App ID and secret, then authorize the connection on Threads. Zugoid requests `threads_basic` and `threads_keyword_search`. Meta requires App Review for public search. Before approval, results are limited to posts by the connected account. [Meta’s Threads search documentation](https://developers.facebook.com/documentation/threads/keyword-search)

With **Research the web** for both the Agent and the person asking, an Agent on any supported model can look up keywords or topic tags, narrow results by author or date, and cite original posts. The long-lived connection expires after up to 60 days. Reconnect from Integrations to renew it. [Meta’s token documentation](https://developers.facebook.com/documentation/threads/get-started/long-lived-tokens)

### Instagram Search

The Owner sets up **Server settings → Integrations → Instagram Search** with an Instagram Business or Creator account linked to a Facebook Page. In Meta App Review, get approval for **Instagram Public Content Access** and `instagram_basic`. Generate a Facebook User access token for that app as a person with access to the linked Page. For a Page role granted through Business Manager, Meta also requires `pages_read_engagement`, `business_management`, or `ads_management`. [Meta’s Hashtag Search requirements](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-facebook-login/hashtag-search) · [Token and permissions reference](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-hashtag-search#reading)

Save the numeric Instagram professional account ID and the Facebook User access token in Zugoid. You can find the account ID in the linked Page’s `instagram_business_account.id` field. Use a long-lived token and replace it here when it expires or is revoked. [Meta’s setup guide](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-facebook-login/get-started) · [Long-lived User access tokens](https://developers.facebook.com/documentation/facebook-login/guides/access-tokens/get-long-lived)

With **Research the web** for both the Agent and the person asking, an Agent can search one hashtag per call using any supported model. It can ask for popular posts or posts from the last 24 hours and cite original links. Meta allows 30 distinct hashtags per professional account in a rolling seven-day period. [Meta’s recent media reference](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-hashtag/recent-media)

### TikTok Trends

In **Server settings → Integrations → TikTok Trends**, the Owner saves a TikTok for Business advertiser ID and access token. Authorize your developer app for the Discovery endpoints using the advertiser account. Use the token and the corresponding ID from `advertiser_ids`. [TikTok advertiser authorization](https://business-api.tiktok.com/gateway/docs/index?doc_id=1738373141733378&identify_key=c0138ffadd90a955c1f0670a56fe348d1d40680b3c89461e09f78ed26785164b) · [Obtain an advertiser access token](https://business-api.tiktok.com/portal/docs/obtain-an-advertiser-access-token/v2.0)

With **Research the web** for both the Agent and the person asking, an Agent on any supported model can look up one trending hashtag in a country and get links to its top videos. Choose a 1-, 7-, 30- or 120-day ranking period. The defaults are the US and seven days. The hashtag has to appear in TikTok’s trend list and the video rankings cover the hashtag’s top countries. Keyword search across public videos is available through TikTok’s Research Tools for approved non-commercial projects. [Trending video endpoint](https://business-api.tiktok.com/portal/docs/get-trending-videos-related-to-hashtags/v1.3) · [Research Tools eligibility](https://developers.tiktok.com/docs/en/research-api-faq/)

## Connect ChatGPT

ChatGPT uses your ChatGPT plan instead of an API key.

1. In **Server settings → Models**, select **Add provider** (Owner) or **Connect ChatGPT** (Members), and choose **ChatGPT / Codex**.
2. Select **Continue with ChatGPT** and approve in the ChatGPT tab that opens.
3. ChatGPT then opens a page at an address starting with `http://127.0.0.1:1455` that cannot load. That is expected: OpenAI returns the sign-in only to your own computer. Copy that page's full address.
4. Paste it into Zugoid and select **Finish connecting**. The address works once and expires in 10 minutes.

When Zugoid runs on your own computer at `localhost` or `127.0.0.1`, the sign-in finishes on its own and you do not need to paste anything.

By default, a ChatGPT connection serves only the person who connected it. To let others use it, the person who connected it turns on **Share with everyone on this Server**. Every Member's Agents and AI functions can then use that plan, and their requests count against its limits. Only the person who connected it can change this.

Connecting ChatGPT does not sign anyone in to Zugoid or grant membership. Removing the connection stops its use in Zugoid and tries to revoke the sign-in. If Zugoid says remote revocation was not confirmed, disconnect Zugoid in your ChatGPT settings.

## Workers AI

On a Cloudflare Server, Workers AI appears at the top of the Providers list as **Included with this Server**. It cannot be removed here. Open it to turn **Available to agents** off or choose which models appear in model pickers.

## Choose a default model

Connecting a Provider never selects a default. Without a default, each Agent needs its own model.

1. Open **Server settings → Models → Defaults**.
2. Under **Model defaults**, choose a **Default model**, or **No default model**.

An Agent's own model overrides the default, and a conversation's model picker overrides both. If a chosen model is disabled or unavailable, Runs fail with an explanation; Zugoid never silently switches to another model.

## AI functions

AI functions are small Server jobs that use a model directly, without an Agent. Assign them in **Server settings → Models → Defaults → AI functions**. All start **Disabled**, and none inherits the default model.

| Function | What it does |
| --- | --- |
| Help with Apps | Drafts Apps from Database Views. Apps are paused in this release. |
| Thread titles | Names new Threads from their first message. Existing titles stay. |
| Web search | Search for Agents. Choose a model that supports tool calls on an OpenRouter connection with **Web search** enabled. An Exa key under **Server settings → Integrations** takes precedence. |
| Images | Draws pictures an Agent asks for while it works in a Task's box, such as the art of a game, and saves each as a file in its checkout. Choose a Nano Banana model on Google Gemini or an OpenRouter model that outputs images. Without an assignment, Agents use the Avatars model, or else Nano Banana on the Server’s OpenRouter connection. |
| Avatars | Draws profile pictures for Members and Agents. Choose a Nano Banana model on Google Gemini or an OpenRouter model that outputs images. |
| YouTube videos | Lets Agents with **Research the web** analyze public YouTube links. Choose a video-capable model on a direct Google Gemini connection. |
| Image descriptions | Describes attached images for Agents whose model cannot see them. |
| Voice transcription | Transcribes chat recordings, Desktop dictation and audio attachments for Agents. |

Each function lists only models that can do the job. Descriptions and transcripts reach the Agent marked as untrusted data. AI function calls are limited to 20 per Member per minute.

Personal ChatGPT connections that are not shared serve only their owner's requests; other Members see them as unavailable.

### Nano Banana on Gemini

Open your **Google Gemini** connection in **Server settings → Models → Providers**. Add an available Nano Banana image model from its model list and save. Under **Models → Defaults → AI functions**, assign it to **Images**, **Avatars**, or both. The Server uses the Google AI Studio key on that connection. [Google’s Nano Banana model guide](https://aistudio.google.com/docs/image-generation)

### Generate avatars

With **Avatars** assigned, profile and Agent settings show **Generate**. Describe the picture, optionally add up to three reference images, and keep **Zugoid style** for a toy-like black-and-white character shaped after the Zugoid logo. Preview it, then select **Use this picture**.

## Watch a YouTube video

In **Server settings → Models → Defaults → AI functions**, choose a Google Gemini model for **YouTube videos**. Any Agent with **Research the web** can then analyze a public YouTube link using that connection. Grant the same permission to the Member who starts the Run.

Paste the link in an Agent conversation and say what you want from the video, such as a summary or the steps in a tutorial with timestamps. The Agent can watch clips of up to five minutes per call and request other time ranges for longer videos. Zugoid sends the video link and the Agent's question to Google. The result includes the original link and the requested time range.

## Images and voice

When a message has images attached, the Agent receives the sender's own images from that conversation if its model accepts images. If it does not, the **Image descriptions** function supplies a description instead; without either, the Agent says it cannot view them. Voice messages reach Agents as text through **Voice transcription**.

For **Transcribe** in Chat and **Server mic** on Desktop, the Server uses the model assigned to **Voice transcription**. If none is assigned and Workers AI is connected, it uses Whisper Large v3 Turbo. Each request sends up to a minute of audio to the provider. The Server returns the text without storing another copy of the recording.

## Related

- [Agents overview](overview.md)
- [Create your first Agent](../get-started/first-agent.md)
- [Costs and limits on Cloudflare](../cloudflare/costs-and-limits.md)
