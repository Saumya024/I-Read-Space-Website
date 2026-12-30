# WhatsApp Flows booking setup

Preview only until every step below is done and tested in draft mode.

## Versions
- Flow JSON: 7.3
- Data API: 4.0
- Flow message version: 3

## Remaining Meta setup
1. Confirm Flows eligibility for the I Read Space WhatsApp account. Meta may require a verified business, high message quality, and sufficient messaging limit. The business was unverified when this was built.
2. Generate a 2048-bit RSA key pair outside the repo. Store the private key only as Vercel env `WHATSAPP_FLOW_PRIVATE_KEY` in Preview first, then Production after approval. Never commit it.
3. Upload and sign the public key for phone number ID `1163656906827035`:
   `POST https://graph.facebook.com/v21.0/1163656906827035/whatsapp_business_encryption`
   with form field `business_public_key`, using a token with `whatsapp_business_messaging`. Verify signature status is valid. Re-upload after number re-registration or public-key alerts.
4. Deploy preview so the endpoint exists at `https://<preview-host>/api/whatsapp/flow`. Production endpoint will be `https://ireadspace.com/api/whatsapp/flow`.
5. Create the Flow in WhatsApp Manager or Flows API using `whatsapp/booking-flow.json`, connect Meta app I Read Space (`1871665467599078`), set `endpoint_uri` to the endpoint above, and keep it in draft.
6. Set Vercel Preview env `WHATSAPP_BOOKING_FLOW_ID` to the draft Flow ID. Optional `WHATSAPP_FLOW_TOKEN_SECRET`; otherwise the existing app secret signs flow tokens.
7. Test draft Flow end to end: recognised returning, missing email, ambiguous phone name check, first-time details, held slot exclusion, Razorpay test payment link, Pay Securely CTA, calendar confirmation.
8. Publish the Flow only after draft testing and Dhanushri approval. Then set Production `WHATSAPP_BOOKING_FLOW_ID` and `WHATSAPP_FLOW_PRIVATE_KEY`, point `endpoint_uri` to production, and redeploy.

## Fallback
Without `WHATSAPP_BOOKING_FLOW_ID`, Book a Session offers Website (Fastest) / Book Here in Chat; Book Here in Chat runs the native button/list booking fallback (returning recognition by sender number, live Cal slots in IST, details one by one, summary, Razorpay Pay Securely link). Greeting is 3 reply buttons: Book a Session, View Prices/Services, Chat with Saumyaa. There is no FAQ flow.
