# Supabase hosting

Approved in conversation on 2026-09-10: host the existing application programming
interface (API) and coach worker in Supabase Edge Functions. Keep the shared
pipeline, coach, storage paths, data layer, and phone-side extraction/rendering.

The API preserves its routes behind a Fetch request adapter. Bundle validated
skill JSON with the functions. Authenticate hosted requests using Supabase Auth,
stamp ownership, and scope history and coaching memory to the owner. The app
continues to access backend services only through the API.

Each private worker invocation consumes one durable queue message. Explicit
coaching deadlines fit the function lifetime and queue visibility lease. Failed
jobs retry up to a fixed limit; completion is idempotent. Immediate wake-up keeps
latency low, with scheduled recovery for missed invocations. Credentials stay in
server secrets. Deployment must prove a real result with source `claude`.

Existing unowned development data remains unowned and is not exposed to hosted
users. Existing local development remains available. Live deployment status is
reported separately from unit tests and bundle verification.
