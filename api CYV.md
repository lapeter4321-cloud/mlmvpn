
CreateYourVPN Partner API v1
A server-to-server API for managing end users: create a customer, grant them a plan, hand them a subscription link, read their consumption.

Base URL: https://api.createyourvpn.com/api/v1/partner-api

The version is part of the URL. Breaking changes ship under a new prefix (/api/v2/...); the v1 contract does not change. Ignore unknown fields in JSON responses so that backwards-compatible additions do not break you.

Getting started
Issue a key in the partner panel and save it — the full string is shown once, we only store a hash.
Duplicate the CYV Partner API - template environment, put your key in the apiKey variable, and select the environment in the top right corner.
Send Key and configuration -> Who am I. A 200 means you are ready, and key.scopes shows your permissions straight away.
One thing to know before you write any code: POST /users does not give the customer access. They are created with an already-expired term and start working only after the first POST /users/{id}/grant — unless you create them with "activate": true, which is the right call when your model hands out a free tier or a trial before payment.

From there you can run the whole collection through the Collection Runner: the requests are ordered as an end-to-end scenario — create a customer, grant a plan, check the subscription and usage, rotate the link, delete.

Authentication
http
Authorization: Bearer •••••••
Alternatively, send the same value in an X-API-Key header.

The key is for server-to-server integrations only. Requests carrying browser headers such as Origin or Sec-Fetch-Site are rejected with 403 browser_forbidden. Never put the key in frontend code.

Key scopes

Scope	Grants access to
config:read	Storefront config, locations, information about the key
users:read	Reading users, subscriptions and traffic
users:write	Creating, updating, deleting, granting plans, rotating links
Units and formats
Field	Format
expire, expiresAt	Unix time, seconds
createdAt, onlineAt, from, to	RFC 3339
dataLimit, usedTraffic, lifetimeUsedTraffic, remaining	bytes
dataLimit absent or 0	unlimited traffic
expire absent or 0	no expiry
id	opaque identifier; store it from the response, never derive it from the email
Rate limits
Shared: 120 requests per minute per key.
GET /users: a separate budget of 10 requests per minute per key.
Exceeding either returns 429 rate_limited with a Retry-After header in seconds. Limits are a service setting and may differ per environment; read the actual value from key.rateLimitPerMinute in GET /me.

Idempotency
The Idempotency-Key header is required on three operations:

DELETE /users/{id}
POST /users/{id}/grant
POST /users/{id}/subscription/rotate
One key = one business event; every retry of that event sends the same key. Results are kept for 24 hours and the key may be at most 128 characters long.

Retrying a completed operation returns the same JSON plus an Idempotent-Replay: true header. If a request with that key is still running you get 409 conflict and Retry-After: 2.

In this collection the header is filled with the dynamic dc2109c4-59a5-4be2-94c8-316366a82ace so the requests can be tried by hand. In production, send an identifier of your own event (order number, payment id) — otherwise idempotency buys you nothing.

Error format
json
{
  "error": {
    "code": "validation_failed",
    "message": "Validation failed",
    "detail": "optional lower-level detail"
  }
}
Branch on the HTTP status and the stable error.code; keep message and detail for your logs. detail is not always present.

View More
HTTP	error.code	Meaning
400	validation_failed	Malformed JSON, parameter or required header
401	unauthorized	Key missing, invalid, revoked or expired
402	max_required	The partner has no active Max subscription, and the API is available only on it
402	partner_suspended	Partner service is suspended
403	browser_forbidden	Key was used from a browser
403	forbidden_scope	Key lacks the required scope
404	not_found	User or other requested object not found
405	method_not_allowed	The method is not supported on this path; the Allow header lists the ones that are
409	conflict	State conflict, external id taken, or operation still running
429	rate_limited	Rate limit exceeded; honour Retry-After
500	internal	Internal error
503	cluster_not_ready	Storefront cluster is not ready yet
503	unavailable	Transient dependency failure; safe to retry
Use exponential backoff with jitter for 429 and retryable 503. When retrying an idempotent write, always reuse the original Idempotency-Key.

AUTHORIZATION
Bearer Token
Token
•••••••

POST
Rotate the subscription link
https://api.createyourvpn.com/api/v1/partner-api/users//subscription/rotate
Issues a new link and reissues the customer's credentials at the same time. The second part is essential: without it, anyone who already has the old link stays connected through the config they imported earlier.

The old link stops working permanently. Warn the customer before you call this — they will have to reimport the config in every app.

Requires Idempotency-Key. On top of the shared budget there is a separate per-user rate limit; calling it too often returns 429 with Retry-After.

Required scope: users:write.

AUTHORIZATION
Bearer Token
This request is using Bearer Token from collectionCreateYourVPN Partner API v1
HEADERS
Accept
application/json

Idempotency-Key
c4302e02-757b-486d-888d-b8c775ce6f5e

Required. One key = one business event. In production, send an identifier of your own event (order number, payment id) rather than a random GUID — only then does a retry return the stored result instead of performing the operation again. Results are kept for 24 hours; the key may be at most 128 characters long.

Example Request
200 OK
View More
curl
curl --location --request POST 'https://api.createyourvpn.com/api/v1/partner-api/users//subscription/rotate' \
--header 'Accept: application/json' \
--header 'Idempotency-Key: 485c6b65-f5f2-4945-b889-9a814b946710'
200 OK
Example Response
Body
Headers (1)
json
{
  "url": "https://acme-sub.subscriberhub.xyz/sub/new-opaque-token"
}
4. Deletion
Kept at the end so that running the whole collection works as an end-to-end scenario instead of deleting the user too early.

AUTHORIZATION
Bearer Token
This folder is using Bearer Token from collectionCreateYourVPN Partner API v1
DELETE
Delete a user
https://api.createyourvpn.com/api/v1/partner-api/users/
Requires Idempotency-Key. Deleting again with the same key returns the same result. If the user is already gone because of a delete race, the operation still counts as successful — you do not need to special-case that.

This request sits in its own folder at the end of the collection on purpose: it lets a full Collection Runner pass read as an end-to-end scenario (create, grant, verify, delete) without destroying the user before the other requests have used them.

Required scope: users:write.

AUTHORIZATION
Bearer Token
This request is using Bearer Token from collectionCreateYourVPN Partner API v1
HEADERS
Accept
application/json

Idempotency-Key
60a9fac6-fee7-4703-8a76-9b6cafda0474

Required. One key = one business event. In production, send an identifier of your own event (order number, payment id) rather than a random GUID — only then does a retry return the stored result instead of performing the operation again. Results are kept for 24 hours; the key may be at most 128 characters long.

Example Request
200 OK
View More
curl
curl --location --request DELETE 'https://api.createyourvpn.com/api/v1/partner-api/users/' \
--header 'Accept: application/json' \
--header 'Idempotency-Key: d36dd278-7e29-4804-a2da-76831a9d03db'
200 OK
Example Response
Body
Headers (1)
json
{
  "deleted": true
}