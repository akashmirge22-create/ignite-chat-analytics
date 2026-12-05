# Ignite Chat Analytics — सेटअप मार्गदर्शक

DoubleTick च्या chats वर आधारित dashboard: कोणत्या chats ला reply pending आहे, agent-wise आकडे, आणि गेल्या 14 दिवसांचा ट्रेंड.

## फोल्डर रचना

```
ignite-chat-analytics/
├─ public/index.html          dashboard पेज (#/overview, #/pending, #/agents)
├─ functions/api/webhook.js   DoubleTick चे events स्वीकारतो
├─ functions/api/stats.js     dashboard ला आकडे देतो
├─ schema.sql                 database tables
└─ wrangler.toml              Cloudflare सेटिंग्ज
```

## Step 1: Database बनवा
Computer वर Node.js असेल तर terminal मध्ये:

```
npm i -g wrangler
wrangler login
wrangler d1 create ignite-chat-analytics
```
आलेला `database_id` `wrangler.toml` मधील `REPLACE_WITH_YOUR_D1_DATABASE_ID` च्या जागी टाका. मग tables बनवा:

```
wrangler d1 execute ignite-chat-analytics --remote --file=schema.sql
```
(Terminal वापरायचे नसेल तर Cloudflare dashboard → Storage & Databases → D1 → तुमचे database → Console मध्ये `schema.sql` ची सामग्री पेस्ट करून चालवा.)

## Step 2: GitHub वर टाका
नवीन repo बनवा (उदा. `ignite-chat-analytics`) आणि हा पूर्ण folder त्यात upload/push करा.

## Step 3: Cloudflare Pages वर deploy करा
1. Cloudflare → Workers & Pages → Create → Pages → **Connect to Git** → तुमची repo निवडा.
2. Build command: **रिकामे ठेवा**. Build output directory: **`public`**.
3. Deploy करा. तुम्हाला `https://<नाव>.pages.dev` मिळेल.

## Step 4: Secret टाका
Pages project → Settings → Variables and secrets (Production) मध्ये:

| Name | Value |
|---|---|
| `WEBHOOK_KEY` | 32+ अक्षरांची लांब, अवघड random किंमत. तुम्ही ठरवा, कुणालाही देऊ नका. |
| `DEBUG` | सुरुवातीला `1` (नंतर काढून टाका) |

मग project पुन्हा deploy (Retry deployment) करा, म्हणजे बदल लागू होतील.

## Step 5: DoubleTick मध्ये webhook जोडा
DoubleTick → Settings → Webhooks → New Webhook:

- URL: `https://<नाव>.pages.dev/api/webhook?k=<तुमचा WEBHOOK_KEY>`
- Events (फक्त हे पाच): `MESSAGE_RECEIVED`, `MESSAGE_STATUS_UPDATE`, `CHAT_ASSIGNED_TO_AGENT`, `CHAT_UNASSIGNED`, `CLOSE_CONVERSATION`

## Step 6: Test
1. Ignite Academy च्या नंबरवर स्वतःच्या मोबाईलवरून message पाठवा.
2. Dashboard उघडा. ती chat "Waiting for a reply" मध्ये दिसली पाहिजे.
3. DoubleTick मधून reply द्या. ती chat काही सेकंदांत यादीतून जाईल.
4. काही दिसले नाही तर D1 Console मध्ये `SELECT * FROM debug ORDER BY id DESC LIMIT 20;` चालवा. तिथे आलेले events (फोन नंबर लपवलेले) दिसतील.

## Step 7: Login लावा (महत्त्वाचे)
Dashboard मध्ये ग्राहकांची नावे आहेत. Cloudflare → Zero Trust → Access → Applications → Add → Self-hosted → तुमचे `*.pages.dev` डोमेन निवडा आणि फक्त तुमच्या team चे email allow करा.
`/api/webhook` हा path Access पासून वगळा (Bypass policy), नाहीतर DoubleTick चे events आत येणार नाहीत. त्याचे संरक्षण `WEBHOOK_KEY` करते.

## लक्षात ठेवा (मर्यादा)
- **फक्त नवीन events:** webhook सुरू केल्यानंतरचाच data साठतो. जुना data आपोआप येत नाही.
- **"Reply" म्हणजे काय:** आपल्या बाजूने गेलेला कोणताही message (`SENT` status), त्यात broadcast/template message सुद्धा येतो. त्यामुळे ग्राहकाच्या message नंतर एखादा broadcast गेला तर ती chat "answered" दिसू शकते.
- **Agent चे नाव:** assignment च्या event मधील मजकुरातून ("X assigned conversation to self") काढले आहे. DoubleTick ने वेगळा format पाठवला तर `parseAgent` function बदलावा लागेल.
- **Payload चे field names:** DoubleTick च्या documentation नुसार लिहिले आहेत, पण तुमच्या account मधील प्रत्यक्ष payload `DEBUG=1` ने तपासा.
- **Signature तपासणी:** DoubleTick signed events पाठवू शकते (`DT_SIGNED_V1`), पण त्याची तपासणी या code मध्ये नाही, कारण त्याची पद्धत मला कळली नाही. सध्या URL मधील `?k=` secret संरक्षण देते. Debug मध्ये headers पाहून signature तपासणी जोडता येईल.
- **फोन नंबर:** database मध्ये साठवले जात नाहीत. फक्त salted hash ठेवला जातो, जेणेकरून "message sent" event योग्य chat शी जुळेल.
- **वेळ:** दिवसांची मोजणी भारतीय वेळेनुसार (IST).
