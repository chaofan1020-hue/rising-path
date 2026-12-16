-- 0190 — `job_country_code`: 尾部国家 > 前置标记；括号内两字母组按上下文判定
--
-- 背景（2026-12-14 线上排查）：`jobs_v3.country_code` 由触发器
-- `jobs_sync_country_code` 调 `public.job_country_code(region)` 生成（见 0161）。
-- 线上仍有四类误判，共约 1,900 行：
--
--   1. 前置的「国家/别名」token 压过尾部显式国家：
--        'Georgia, United States'                  -> GE（格鲁吉亚国）应为 US
--        'Holland, Michigan, United States'        -> NL（荷兰）应为 US
--   2. 括号内 2 字母组被当成 ISO 国家，实际是州邮编：
--        'San Diego, California (CA), us'          -> CA（加拿大）应为 US
--        'Morrisville, North Carolina (NC), us'    -> NC（新喀里多尼亚）应为 US
--        'Memphis, Tennessee (TN), us'             -> TN（突尼斯）应为 US
--   3. 括号内是语言标记：
--        'Montréal (FR)'                           -> FR（法国）应为 CA
--   4. 括号内是纯州邮编（该码没有 country_iso 词条）：
--        'Taylor (TX)'                             -> null 应为 US
--
-- 本迁移只替换函数，不动数据；存量回填用
-- `scripts/jobs-country-code-backfill.sql` 分批执行（idx 区间、可中断、带
-- 回滚表），执行说明见 `docs/ops/job-country-code-resolver-runbook.md`。
--
-- 回滚：重新执行 0161 里的 `job_country_code` 定义（或本文件末尾注释里的
-- `0190_rollback` 段落），函数为 `create or replace`，无表结构变更。

create or replace function public.job_country_code(region text)
returns character
language plpgsql
stable
parallel safe
set search_path = public
as $function$
declare
  v text;
  raw text[];
  segs text[] := '{}';
  s text;
  piece text;
  w text;
  words text[];
  i int;
  n int;
  lasttok text;
  g1 text;
  g2 text;
  found text;
  lastcc char(2);
  citycc char(2);
  statecc char(2);
  isocc char(2);
  isocode text;
  pre text;
  nearby char(2);
  leadcc char(2);
  tailcc char(2);
begin
  if region ~ '^[a-zA-Z]{2,3}\.[a-zA-Z]{2}\.' then
    -- "USA.VA.Reston": dotted triples read better as a comma list.
    v := public.job_location_normalize(replace(region, '.', ','));
  else
    v := public.job_location_normalize(region);
  end if;
  if v is null or v = '' then
    return null;
  end if;
  if v = any (array['worldwide', 'remote', 'world wide', 'anywhere', 'global', 'nationwide', 'all cities', 'various locations', 'multiple locations', 'flexible', 'not specified', 'unknown', '未注明', '不限', '远程']) then
    return null;
  end if;

  -- 0c) Workday-style location codes: "US-CT-EAST HARTFORD...",
  --     "CA-QC-LONGUEUIL...", "IN-KA-BENGALURU...".
  if v ~ '^[a-z]{2}-[a-z]{2}-' then
    g1 := split_part(v, '-', 1);
    g2 := split_part(v, '-', 2);
    if g1 = 'us' then
      return 'US';
    end if;
    if g1 = 'ca' and exists (
      select 1 from public.job_country_taxonomy t
       where t.kind = 'state' and t.token = g2 || ',ca'
    ) then
      return 'CA';
    end if;
    select t.country_code into found
      from public.job_country_taxonomy t
     where t.kind = 'country_iso' and t.token = g1;
    if found is not null and not exists (
      select 1 from public.job_country_taxonomy t
       where t.kind = 'state' and t.token = g1 || ',us'
    ) then
      return found;
    end if;
  end if;

  -- Tokenise: split on commas, clean each part, then split on spaced separators.
  raw := string_to_array(v, ',');
  for i in 1 .. coalesce(array_length(raw, 1), 0) loop
    s := btrim(raw[i]);
    -- "ut: south main st" -> "ut"
    if s ~ '^[a-z]{2}:\s' then
      s := substring(s from '^[a-z]{2}');
    end if;
    s := regexp_replace(s, '^\d{4,7}(-\d{4,7})?\s+', '');          -- leading postcode
    s := regexp_replace(s, '\s+\d{4,7}(-\d{4,7})?$', '');          -- trailing postcode
    s := regexp_replace(s, '\s*\([^)]*\)\s*$', '');                -- "(headquarters)"
    s := regexp_replace(
      s,
      '\s*[\s-]+(office|hq|headquarters|corporate|campus|building|bldg|site|facility|fab\s*\d+|area|(metropolitan|metropolitain|metro)\s*area|metro|state)$',
      '');
    -- Twice: "brownsville, wi corporate office" needs both words stripped.
    s := regexp_replace(
      s,
      '\s*[\s-]+(office|hq|headquarters|corporate|campus|building|bldg|site|facility|fab\s*\d+|area|(metropolitan|metropolitain|metro)\s*area|metro|state)$',
      '');
    s := regexp_replace(s, '\s+(bay)$', '');
    s := regexp_replace(
      s,
      '^(greater|all of|the|hybrid|remote-friendly|remote|home\s*-?\s*based|anywhere|any city|location|multiple|various)\s+',
      '');
    s := btrim(btrim(s), ' -/|~');
    if s = '' then
      continue;
    end if;
    foreach piece in array regexp_split_to_array(s, '\s+[-/|~]\s+') loop
      piece := btrim(btrim(piece), ' -/|~');
      if piece <> '' then
        segs := segs || piece;
      end if;
    end loop;
  end loop;

  n := coalesce(array_length(segs, 1), 0);
  if n = 0 then
    return null;
  end if;
  lasttok := segs[n];

  -- 0) A country marker leading the string: "france > rungis : miami building"
  --    is a French posting, not a US one.
  select t.country_code into leadcc
    from public.job_country_taxonomy t
   where t.kind in ('country', 'alias')
     and t.token = btrim(split_part(segs[1], '>', 1))
   limit 1;

  -- 1) An explicit country in the LAST segment. The guard keeps the genuinely
  --    ambiguous tails out: "London, Ontario" is a city + province, and a tail
  --    that is also a state name is decided by the city pass later.
  if not exists (
    select 1 from public.job_country_taxonomy s2
     where s2.kind = 'state'
       and s2.token = lasttok || ',' || lower(s2.country_code::text)
  ) then
    select t.country_code into tailcc
      from public.job_country_taxonomy t
     where t.kind in ('country', 'alias')
       and t.token = lasttok
     limit 1;
    if tailcc is null and (n >= 3 or v ~ '\([a-z]{2}\)') then
      select t.country_code into tailcc
        from public.job_country_taxonomy t
       where t.kind = 'country_iso' and t.token = lasttok
       limit 1;
    end if;
  end if;

  -- 1b) Leading marker vs trailing country. They usually agree. When they do
  --     not, the state token inside the string breaks the tie:
  --       "US, TN, Lebanon"                  -> Lebanon, Tennessee  => US
  --       "USA - New York - Malta"           -> Malta, New York    => US
  --       "Georgia, United States"           -> Atlanta            => US
  --       "Holland, Michigan, United States" -> Michigan           => US
  --     Nothing confirms either side ("Canada, United States") keeps the
  --     historic leading-marker answer.
  if tailcc is not null then
    if leadcc is null or leadcc = tailcc then
      return tailcc;
    end if;
    if exists (
      select 1 from public.job_country_taxonomy s2
       where s2.kind = 'state'
         and s2.token = segs[1] || ',' || lower(tailcc::text)
    ) then
      return tailcc;
    end if;
    if n > 2 then
      for i in 2 .. n - 1 loop
        if exists (
          select 1 from public.job_country_taxonomy s2
           where s2.kind = 'state'
             and s2.token = segs[i] || ',' || lower(tailcc::text)
        ) then
          return tailcc;
        end if;
      end loop;
    end if;
    return leadcc;
  end if;
  if leadcc is not null then
    return leadcc;
  end if;

  -- 0b) Parenthesised 2-letter group. In real feed data this is usually a state
  --     postal code or a language tag, not an ISO country:
  --       "san diego, california (ca), us"       -> US state CA
  --       "memphis, tennessee (tn), us"          -> US state TN
  --       "montréal (fr)"                        -> French edition, CA
  --     So the place named immediately before the parentheses decides first,
  --     then the ISO table, and last a state-only postal code
  --     ("taylor (tx)" has no country_iso entry).
  isocode := (regexp_match(v, '\(([a-z]{2})\)'))[1];
  if isocode is not null then
    pre := btrim(regexp_replace(v, '\s*\([a-z]{2}\).*$', ''));
    pre := btrim(split_part(pre, ',', coalesce(array_length(string_to_array(pre, ','), 1), 1)));
    if pre <> '' then
      select t.country_code into nearby
        from public.job_country_taxonomy t
       where (t.kind = 'city' and t.token = pre)
          or (t.kind = 'state' and t.token = pre || ',' || lower(t.country_code::text))
       limit 1;
      if nearby is not null then
        return nearby;
      end if;
    end if;
    select t.country_code into found
      from public.job_country_taxonomy t
     where t.kind = 'country_iso' and t.token = isocode
     limit 1;
    if found is not null then
      return found;
    end if;
    select s2.country_code into found
      from public.job_country_taxonomy s2
     where s2.kind = 'state'
       and s2.token = isocode || ',' || lower(s2.country_code::text)
     order by s2.priority
     limit 1;
    if found is not null then
      return found;
    end if;
  end if;

  -- 2) City, right to left. Fixes the historic `Bangalore, IN` -> Indiana
  --    mistake and resolves "City, State, Country" shapes.
  for i in reverse n .. 1 loop
    select t.country_code into citycc
      from public.job_country_taxonomy t
     where t.kind = 'city' and t.token = segs[i]
     limit 1;
    exit when citycc is not null;
  end loop;

  -- 3) State name / postal code, as the last segment or as its last word
  --    ("baldwin ny"). For a two-letter token that is ALSO a country ISO code
  --    (in / ca / de / il) the city pass decides.
  select s2.country_code into statecc
    from public.job_country_taxonomy s2
   where s2.kind = 'state'
     and s2.token = lasttok || ',' || lower(s2.country_code::text)
   order by s2.priority
   limit 1;
  if statecc is null and lasttok ~ '\s[a-z]{2}$' then
    select s2.country_code into statecc
      from public.job_country_taxonomy s2
     where s2.kind = 'state'
       and s2.token = (regexp_match(lasttok, '([a-z]{2})$'))[1] || ',' || lower(s2.country_code::text)
     order by s2.priority
     limit 1;
  end if;
  if statecc is not null then
    if citycc is not null and exists (
      select 1 from public.job_country_taxonomy c
       where c.kind in ('country', 'alias') and c.token = lasttok
    ) then
      return citycc;
    end if;
    if char_length(lasttok) = 2 then
      select t.country_code into isocc
        from public.job_country_taxonomy t
       where t.kind = 'country_iso' and t.token = lasttok
       limit 1;
      if isocc is not null and citycc is not null then
        if citycc = isocc then
          return isocc;
        else
          return statecc;
        end if;
      end if;
    end if;
    return statecc;
  end if;
  if citycc is not null then
    return citycc;
  end if;

  -- 4) Word level: glued shapes like "mississauga ontario canada",
  --    "new york new york united states", "kowloon hong kong".
  words := regexp_split_to_array(v, '[^a-z0-9]+');
  for i in 1 .. coalesce(array_length(words, 1), 0) loop
    w := btrim(words[i]);
    if w = '' then
      continue;
    end if;
    select t.country_code into found
      from public.job_country_taxonomy t
     where t.kind = 'country' and t.token = w
     limit 1;
    if found is not null then
      return found;
    end if;
  end loop;
  if coalesce(array_length(words, 1), 0) >= 2 then
    for i in 1 .. array_length(words, 1) - 1 loop
      select t.country_code into found
        from public.job_country_taxonomy t
       where t.kind in ('country', 'alias')
         and t.token = btrim(words[i]) || ' ' || btrim(words[i + 1])
       limit 1;
      if found is not null then
        return found;
      end if;
    end loop;
    -- 4b) Last word is a US/CA/AU postal code: "baldwin ny" -> US.
    select s2.country_code into found
      from public.job_country_taxonomy s2
     where s2.kind = 'state'
       and s2.token = btrim(words[array_length(words, 1)]) || ',' || lower(s2.country_code::text)
     order by s2.priority
     limit 1;
    if found is not null then
      return found;
    end if;
    -- 4b2) Multi-word city inside a glued string: "san francisco or palo alto",
    --      "avenida ... sao paulo".
    for i in 1 .. array_length(words, 1) - 1 loop
      select t.country_code into found
        from public.job_country_taxonomy t
       where t.kind = 'city'
         and t.token = btrim(words[i]) || ' ' || btrim(words[i + 1])
       limit 1;
      if found is not null then
        return found;
      end if;
    end loop;
  end if;
  -- 4c) Word-level city, right to left.
  for i in reverse coalesce(array_length(words, 1), 0) .. 1 loop
    w := btrim(words[i]);
    if w = '' then
      continue;
    end if;
    select t.country_code into found
      from public.job_country_taxonomy t
     where t.kind = 'city' and t.token = w
     limit 1;
    if found is not null then
      return found;
    end if;
  end loop;

  -- 5) Any segment as a country, then the segment before the last.
  for i in 1 .. n loop
    select t.country_code into found
      from public.job_country_taxonomy t
     where t.kind in ('country', 'alias') and t.token = segs[i]
     limit 1;
    if found is not null then
      return found;
    end if;
  end loop;
  if n > 2 then
    select t.country_code into found
      from public.job_country_taxonomy t
     where t.kind in ('country', 'alias') and t.token = segs[n - 1]
     limit 1;
    if found is not null then
      return found;
    end if;
  end if;

  -- 6) Explicit markers glued into one noisy segment:
  --    "US-CT-EAST HARTFORD-ETC ~ 400 Main St", "Remote - US".
  if v ~ '(^|[^a-z])(usa|u\.s\.a\.?|us|united states|u\.s\.)([^a-z]|$)' then
    return 'US';
  end if;
  if v ~ '(^|[^a-z])(uk|u\.k\.|united kingdom|great britain)([^a-z]|$)' then
    return 'GB';
  end if;
  if v ~ '(^|[^a-z])(uae|u\.a\.e\.)([^a-z]|$)' then
    return 'AE';
  end if;

  return null;
end;
$function$;

comment on function public.job_country_code(text) is
  'D4: region text -> ISO-3166-1 alpha-2 country code, or NULL when the posting has no resolvable country. 0190: trailing country beats a leading state/alias token; a parenthesised 2-letter group defers to the place named before it (state postal codes and language tags are not countries).';
