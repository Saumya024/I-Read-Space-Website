# Instagram + Facebook DM greeting flow: setup

Code: `api/_meta_dm.js`, routed inside existing `/api/whatsapp/webhook`
(payload.object `page`/`instagram`). No new serverless function.
Behaviour: exact hi/hello/menu only, Book/Prices web buttons to
ireadspace.com/links.html, Chat with Saumyaa postback, free text silent
handover + one email alert, human reply (echo) = 7-day silence from last
human activity, no keywords.

## Meta app / permissions needed
Use the existing I Read Space Meta app (1871665467599078) if it can add the
Messenger + Instagram products; otherwise create a second app in the same
business portfolio. Required:
- Facebook Page: I Read Space, linked to Instagram @ireadspace (professional).
- Permissions: `pages_messaging`, `pages_manage_metadata`,
  `instagram_basic`, `instagram_manage_messages`. Advanced access via App
  Review is required to message people who are not app role holders;
  business verification likely required too.
- Webhooks: subscribe Page object fields `messages`, `messaging_postbacks`,
  `message_echoes`; Instagram object fields `messages`, `messaging_postbacks`
  (echoes arrive as message.is_echo). Callback URL:
  `https://ireadspace.com/api/whatsapp/webhook`, verify token = existing
  WHATSAPP_VERIFY_TOKEN value.
- Subscribe the Page itself to the app (POST /{page-id}/subscribed_apps with
  subscribed_fields=messages,messaging_postbacks,message_echoes) and connect
  the Instagram account in the app's Instagram settings.
- Generate a long-lived Page access token for the I Read Space Page.

## Vercel env (Production + Preview)
- `META_DM_PAGE_TOKEN` = Page access token (secret).
- `META_DM_AUTOMATION_ENABLED` = `true` only when ready to go live.
- `META_DM_APP_SECRET` only if a different app is used; otherwise the
  existing WHATSAPP_APP_SECRET signs the webhook.

## Before go-live
1. Keep Meta Business Suite keyword automations OFF (already off).
2. Test with an app-role account: hi, charges free text, Chat tap, Saumyaa
   replying herself, hi again inside 7 days (must stay silent).
3. Only then set META_DM_AUTOMATION_ENABLED=true and redeploy.
