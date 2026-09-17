-- Let 'classify' actually be stored, not just be a number the function knows.
--
-- 20260916120000 taught `consume_api_quota` a 'classify' ceiling of 40/hour but
-- left `api_quota_windows.action`'s check constraint at ('attempt', 'submit')
-- from 20260910164840. So the function computed the ceiling, reached its INSERT,
-- and the row was rejected: "new row for relation api_quota_windows violates
-- check constraint api_quota_windows_action_check". The RPC raised, and since
-- the quota is consumed inside `authorize` - before the route runs - the edge
-- handler turned every skill detection into a 503 with the generic
-- "Service temporarily unavailable" body, which is why the failure did not
-- look like a quota problem from the outside.
--
-- Found on production 2026-09-17 by calling POST /v1/clip-classification
-- against the deployed function: every call 503'd while every other route was
-- healthy.
--
-- The lesson worth keeping: a quota action lives in TWO places - the function's
-- case expression and this constraint. Adding one without the other fails
-- closed at the point of insert rather than at the point of definition.
alter table public.api_quota_windows drop constraint api_quota_windows_action_check;
alter table public.api_quota_windows add constraint api_quota_windows_action_check
  check (action in ('attempt', 'submit', 'classify'));
