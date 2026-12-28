-- 0210: Expand public.job_country_taxonomy with Stage U8-1 verified target-market
-- hubs (Airbus/Thales/GE/BofA/SATS/Engie/Atlas Copco) + US Rio Rancho override
-- + unambiguous non-target cities for deterministic D11 leak detection.
--
-- Pure additive INSERT ... ON CONFLICT DO NOTHING (zero DDL locks).
-- Rollback: execute rollback_0210_u8_1_country_taxonomy_and_guards.sql.

insert into public.job_country_taxonomy (token, kind, country_code, country_name, continent, priority)
values
  -- US disambiguation & corporate hubs (Bank of America, CACI, Humana, ITW)
  ('rio rancho', 'city', 'US', 'united states', 'north_america', 3),
  ('langhorne', 'city', 'US', 'united states', 'north_america', 3),
  ('roseville', 'city', 'US', 'united states', 'north_america', 3),
  ('palmetto', 'city', 'US', 'united states', 'north_america', 3),
  ('yucaipa', 'city', 'US', 'united states', 'north_america', 3),
  ('el dorado hills', 'city', 'US', 'united states', 'north_america', 3),
  ('valley view', 'city', 'US', 'united states', 'north_america', 3),
  ('remote (any state)', 'city', 'US', 'united states', 'north_america', 3),
  ('remote nationwide', 'city', 'US', 'united states', 'north_america', 3),
  -- Canada (Airbus)
  ('fort erie', 'city', 'CA', 'canada', 'north_america', 3),
  -- UK (Santander)
  ('greenock', 'city', 'GB', 'united kingdom', 'europe', 3),
  -- Germany (Airbus, GE, UTF-8 stripped München)
  ('mnchen', 'city', 'DE', 'germany', 'europe', 3),
  ('nordenham', 'city', 'DE', 'germany', 'europe', 3),
  ('wunstorf', 'city', 'DE', 'germany', 'europe', 3),
  -- France (Thales, GE HealthCare, Engie, Atlas Copco)
  ('thonon', 'city', 'FR', 'france', 'europe', 3),
  ('thonon-les-bains', 'city', 'FR', 'france', 'europe', 3),
  ('pont-audemer', 'city', 'FR', 'france', 'europe', 3),
  ('buc', 'city', 'FR', 'france', 'europe', 3),
  ('villeneuve d ascq', 'city', 'FR', 'france', 'europe', 3),
  ('villeneuve-d''ascq', 'city', 'FR', 'france', 'europe', 3),
  ('balma', 'city', 'FR', 'france', 'europe', 3),
  ('champigny-sur-marne', 'city', 'FR', 'france', 'europe', 3),
  ('montigny-le-bretonneux', 'city', 'FR', 'france', 'europe', 3),
  ('la garenne-colombes', 'city', 'FR', 'france', 'europe', 3),
  ('vitry-sur-seine', 'city', 'FR', 'france', 'europe', 3),
  -- Belgium / Spain / Austria / Singapore
  ('zaventem', 'city', 'BE', 'belgium', 'europe', 3),
  ('hasselt', 'city', 'BE', 'belgium', 'europe', 3),
  ('zamudio', 'city', 'ES', 'spain', 'europe', 3),
  ('zipf', 'city', 'AT', 'austria', 'europe', 3),
  ('airfreight terminal 5', 'city', 'SG', 'singapore', 'asia', 3),
  -- Unambiguous non-target cities so job_country_code flags D11 leaks deterministically
  ('pingxiang', 'city', 'CN', 'china', 'asia', 3),
  ('nanchang', 'city', 'CN', 'china', 'asia', 3),
  ('zunyi', 'city', 'CN', 'china', 'asia', 3),
  ('quzhou', 'city', 'CN', 'china', 'asia', 3),
  ('shaoguan', 'city', 'CN', 'china', 'asia', 3),
  ('pingdingshan', 'city', 'CN', 'china', 'asia', 3),
  ('yancheng', 'city', 'CN', 'china', 'asia', 3),
  ('wenzhou', 'city', 'CN', 'china', 'asia', 3),
  ('ilheus', 'city', 'BR', 'brazil', 'south_america', 3),
  ('ilhéus', 'city', 'BR', 'brazil', 'south_america', 3),
  ('cajamar', 'city', 'BR', 'brazil', 'south_america', 3),
  ('zacualtipan', 'city', 'MX', 'mexico', 'north_america', 3),
  ('zapopan', 'city', 'MX', 'mexico', 'north_america', 3),
  ('ciudad del carmen', 'city', 'MX', 'mexico', 'north_america', 3),
  ('campeche', 'city', 'MX', 'mexico', 'north_america', 3),
  ('tabasco', 'city', 'MX', 'mexico', 'north_america', 3),
  ('cunduacan', 'city', 'MX', 'mexico', 'north_america', 3),
  ('cunduacán', 'city', 'MX', 'mexico', 'north_america', 3),
  ('tanauan', 'city', 'PH', 'philippines', 'asia', 3),
  ('nongsa', 'city', 'ID', 'indonesia', 'asia', 3),
  ('senai', 'city', 'MY', 'malaysia', 'asia', 3),
  ('al-khobar', 'city', 'SA', 'saudi arabia', 'asia', 3)
on conflict (token, kind) do nothing;
