/*
 * LXR bridge: loads real data from the existing Next API and boots the
 * prototype app. app.js is injected immediately so the static shell paints
 * before any API response; jobs are the only blocking dataset and the list
 * renders a skeleton until they arrive. Every response then publishes a
 * `lxr:*` CustomEvent and app.js re-renders the matching slice (no event
 * bindings are repeated). `lxr:bootstrap` fires once all datasets settle.
 */
(function () {
  'use strict';

  var SESSION_KEY = 'liorvix.auth.session.v1';
  var PAGE_SIZE = 100;

  // One-time guard: a failed boot must be retryable without injecting app.js
  // twice (which would duplicate every listener bound inside its IIFE).
  var appLoaded = false;

  function emit(name, detail) {
    try {
      window.dispatchEvent(new CustomEvent(name, { detail: detail || {} }));
    } catch (e) {
      /* CustomEvent is available in every supported browser; ignore exotic hosts. */
    }
  }

  // Deployment config, injected by /config.js (loaded before this file) as
  // `window.WORKSPACE_CONFIG = { apiBase: '', loginBase: '' }`. Empty defaults
  // mean "same origin": the standalone server proxies /api/* and /login* to the
  // Next app, which is exactly what the old /workspace/ mount did.
  function config() {
    return window.WORKSPACE_CONFIG || {};
  }

  function trimTrailingSlash(value) {
    return String(value == null ? '' : value).replace(/\/+$/, '');
  }

  function apiUrl(path) {
    var base = trimTrailingSlash(config().apiBase);
    var target = String(path == null ? '' : path);
    if (!base) return target;
    if (!target) return base + '/';
    return target.charAt(0) === '/' ? base + target : base + '/' + target;
  }

  // loginBase is only ever a login-entry prefix. Accept `http://host:5200`,
  // `http://host:5200/`, `http://host:5200/old/` and tolerate a stray query or
  // hash on it: keep origin + path, drop `?`/`#` and trailing slashes.
  function loginBasePath(raw) {
    var value = String(raw == null ? '' : raw).trim();
    if (!value) return '';
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
      try {
        var parsed = new URL(value);
        return parsed.origin + trimTrailingSlash(parsed.pathname);
      } catch (e) {
        /* fall through to the string form */
      }
    }
    return trimTrailingSlash(value.split(/[?#]/)[0]);
  }

  function belongsToThisOrigin(url) {
    try {
      return new URL(url, location.href).origin === location.origin;
    } catch (e) {
      return true;
    }
  }

  // 401s leave this origin whenever loginBase points at the Next app, so the
  // `next=` round-trip must come back to this document's own path. A root-
  // relative `next` is resolved by the *login* origin, which lands on the old
  // site; when the login page is cross-origin, send this document's absolute
  // URL instead. Note: tokens live in per-origin localStorage, so a
  // cross-origin login does NOT share the session — production must serve both
  // under one origin (same-origin reverse proxy), not two ports.
  function loginUrl() {
    var base = loginBasePath(config().loginBase);
    var back = location.pathname + location.search + location.hash;
    if (base && !belongsToThisOrigin(base)) back = location.origin + back;
    return base + '/login?next=' + encodeURIComponent(back);
  }

  var REGION_RULES = [
    ['HK', /\b(hong kong|hongkong)\b|香港/i],
    ['TW', /\b(taiwan|taipei|taichung|tainan|hsinchu)\b|台湾|台灣/i],
    ['SG', /\bsingapore\b|新加坡/i],
    ['JP', /\b(japan|tokyo|osaka|kyoto)\b|日本/i],
    ['KR', /\b(korea|seoul|pangyo|busan)\b|韩国|韓國/i],
    ['CN', /\b(china|shanghai|beijing|shenzhen|guangzhou|hangzhou|suzhou|nanjing|wuhan|chengdu|xi'?an)\b|中国|中國/i],
    ['CA', /\b(canada|toronto|vancouver|montreal|ottawa|calgary|ontario|quebec)\b|加拿大/i],
    ['UK', /\b(united kingdom|uk|england|scotland|wales|london|manchester|edinburgh|bristol)\b|英国|英國/i],
    ['IE', /\b(ireland|dublin)\b|爱尔兰/i],
    ['DE', /\b(germany|berlin|munich|frankfurt|hamburg|cologne)\b|德国|德國/i],
    ['FR', /\b(france|paris|toulouse|lyon)\b|法国|法國/i],
    ['NL', /\b(netherlands|amsterdam|rotterdam|eindhoven)\b|荷兰|荷蘭/i],
    ['ES', /\b(spain|madrid|barcelona|valencia)\b|西班牙/i],
    ['IT', /\b(italy|milan|rome|turin)\b|意大利/i],
    ['SE', /\b(sweden|stockholm|gothenburg)\b|瑞典/i],
    ['CH', /\b(switzerland|zurich|geneva|basel)\b|瑞士/i],
    ['PL', /\b(poland|warsaw|krakow|wroclaw)\b|波兰/i],
    ['TR', /\b(turkey|istanbul|ankara)\b|土耳其/i],
    ['IL', /\b(israel|tel aviv|haifa|herzliya)\b|以色列/i],
    ['AE', /\b(uae|united arab emirates|dubai|abu dhabi)\b|阿联酋/i],
    ['IN', /\b(india|mumbai|bangalore|bengaluru|pune|delhi|hyderabad|chennai|gurgaon|noida)\b|印度/i],
    ['AU', /\b(australia|sydney|melbourne|brisbane|perth|canberra)\b|澳大利亚|澳洲/i],
    ['NZ', /\b(new zealand|auckland|wellington)\b|新西兰/i],
    ['BR', /\b(brazil|sao paulo|são paulo|rio de janeiro)\b|巴西/i],
    ['MX', /\b(mexico|mexico city|guadalajara|monterrey)\b|墨西哥/i],
    ['ZA', /\b(south africa|cape town|johannesburg)\b|南非/i],
    ['ID', /\b(indonesia|jakarta)\b|印尼/i],
    ['MY', /\b(malaysia|kuala lumpur|penang|pulau pinang)\b|马来西亚/i],
    ['TH', /\b(thailand|bangkok)\b|泰国/i],
    ['VN', /\b(vietnam|hanoi|ho chi minh)\b|越南/i],
    ['PH', /\b(philippines|manila|cebu)\b|菲律宾/i],
    ['US', /\b(united states|u\.s\.|usa)\b|,\s*(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\b/i],
  ];

  var DIRECTION = {
    SDE: 'Software',
    'ML/AI': 'AI',
    Data: 'Data',
    PM: 'Product',
    Infra: 'Infra',
  };

  var overlay = null;

  function showOverlay(message, retry) {
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'lxr-boot';
      overlay.setAttribute(
        'style',
        'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;' +
          'justify-content:center;flex-direction:column;gap:14px;background:#F1F0EC;' +
          'color:#001D21;font:500 14px/1.5 Geist,system-ui,sans-serif;'
      );
      document.body.appendChild(overlay);
    }
    overlay.innerHTML = '';
    var spinner = document.createElement('div');
    spinner.setAttribute(
      'style',
      'width:26px;height:26px;border:2px solid rgba(0,29,33,.15);border-top-color:#001D21;' +
        'border-radius:50%;animation:lxr-spin .8s linear infinite'
    );
    if (!document.getElementById('lxr-spin-style')) {
      var style = document.createElement('style');
      style.id = 'lxr-spin-style';
      style.textContent = '@keyframes lxr-spin{to{transform:rotate(360deg)}}';
      document.head.appendChild(style);
    }
    var text = document.createElement('div');
    text.textContent = message;
    overlay.appendChild(spinner);
    overlay.appendChild(text);
    if (retry) {
      var btn = document.createElement('button');
      btn.textContent = '重试';
      btn.setAttribute(
        'style',
        'margin-top:6px;padding:8px 18px;border:1px solid #001D21;border-radius:999px;' +
          'background:transparent;color:#001D21;font:inherit;cursor:pointer'
      );
      btn.onclick = function () {
        retryBoot();
      };
      overlay.appendChild(btn);
    }
  }

  function hideOverlay() {
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    overlay = null;
  }

  function fail(error) {
    console.error('[LXR] boot failed', error);
    showOverlay('工作台数据加载失败：' + (error && error.message ? error.message : '未知错误'), true);
  }

  function token() {
    if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') return null;
    try {
      var raw = localStorage.getItem(SESSION_KEY);
      var session = raw ? JSON.parse(raw) : null;
      return session && session.access_token ? session.access_token : null;
    } catch (e) {
      return null;
    }
  }

  function api(path, options) {
    var opts = options || {};
    var headers = new Headers(opts.headers || {});
    var accessToken = token();
    if (accessToken) headers.set('Authorization', 'Bearer ' + accessToken);
    if (opts.body && typeof opts.body === 'string' && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return fetch(apiUrl(path), Object.assign({}, opts, { headers: headers, credentials: 'same-origin' })).then(
      function (response) {
        if (response.status === 401) {
          location.href = loginUrl();
          throw new Error('登录已过期');
        }
        if (!response.ok) {
          var error = new Error('HTTP ' + response.status + ' ' + path);
          error.status = response.status;
          throw error;
        }
        return response;
      }
    );
  }

  function regionCode(raw, workModel) {
    var text = String(raw || '');
    for (var i = 0; i < REGION_RULES.length; i += 1) {
      if (REGION_RULES[i][1].test(text)) return REGION_RULES[i][0];
    }
    if (workModel === 'remote') return 'Remote';
    return 'Other';
  }

  function mapLevel(level, title) {
    if (/\b(intern|internship|new grad|graduate|2027)\b/i.test(title)) return 'New Grad';
    if (level === 'intern') return 'New Grad';
    if (level === 'entry') return 'Entry';
    if (level === 'mid') return 'Mid';
    if (level === 'senior' || level === 'lead') return 'Senior';
    return '未标注';
  }

  function mapMode(workModel) {
    if (workModel === 'remote') return 'Remote';
    if (workModel === 'hybrid') return 'Hybrid';
    if (workModel === 'onsite') return 'Onsite';
    return '未标注';
  }

  function mapSalary(salary) {
    if (!salary || typeof salary.min !== 'number') return { pay: 0, payText: '' };
    var min = salary.min;
    var max = typeof salary.max === 'number' ? salary.max : null;
    var yearlyMin = salary.interval === 'hour' ? min * 2080 : salary.interval === 'month' ? min * 12 : min;
    var yearlyMax =
      max == null ? null : salary.interval === 'hour' ? max * 2080 : salary.interval === 'month' ? max * 12 : max;
    var pay = Math.round(yearlyMin / 1000);
    var text;
    if (salary.interval === 'hour') {
      text = salary.currency + ' ' + min + (max == null ? '' : '–' + max) + ' / hr';
    } else {
      text =
        salary.currency +
        ' ' +
        Math.round(yearlyMin / 1000) +
        'K' +
        (yearlyMax == null ? '' : '–' + Math.round(yearlyMax / 1000) + 'K') +
        ' / yr';
    }
    return { pay: pay, payText: text };
  }

  function mapJob(job) {
    var card = job.card_v2 || job.card;
    if (!card) return null;
    var company = card.company || {};
    var name = company.name || job.company || '未知公司';
    var salary = mapSalary(card.salary);
    var mode = card.location && card.location.workModel;
    var posted = card.postedAt || job.posted_at || job.first_seen_at;
    var ago = posted ? Math.max(1, Math.round((Date.now() - new Date(posted).getTime()) / 60000)) : 0;
    var industry = Array.isArray(company.industry) ? company.industry[0] : company.industry;
    var industryText = industry || '';
    if (company.fundingStage) industryText += (industryText ? ' · ' : '') + company.fundingStage;
    var direction = job.direction || job.direction_category || '';
    var skills = (card.skills || []).map(function (skill) {
      return skill && skill.name ? skill.name : String(skill || '');
    });

    return {
      id: String(card.id || job.id || ''),
      c: name,
      i: String(name).trim().charAt(0).toUpperCase() || '?',
      title: card.title || job.title || '未命名岗位',
      ind: industryText,
      city: (card.location && card.location.label) || job.region || '—',
      region: regionCode(job.region || (card.location && card.location.label), mode),
      fn: DIRECTION[direction] || 'Other',
      mode: mapMode(mode),
      level: mapLevel(card.level, card.title || ''),
      exp: job.experience_min_years
        ? job.experience_min_years + '+ 年'
        : job.experience_max_years
          ? '≤' + job.experience_max_years + ' 年'
          : '',
      pay: salary.pay,
      payText: salary.payText || job.salary_range || '面议',
      ago: ago,
      fresh: ago < 1440,
      visa: card.sponsorship && (card.sponsorship.kind === 'explicit' || card.sponsorship.kind === 'likely'),
      tags: [],
      skills: skills,
      url: card.detailHref || (job.id ? '/jobs/' + job.id : ''),
    };
  }

  /* ---------------------------------------------------------------- 岗位详情
   * GET /api/jobs/{id} → { job, linkCheck }. The detail payload is ~20 KB and
   * takes 1–4 s, so the app calls it only when a drawer opens. A 30 s memory
   * cache keeps re-opening the same card instant; failures are never cached.
   * `options.signal` lets the drawer abort in-flight reads on close.
   */
  var JOB_DETAIL_TTL = 30000;
  var jobDetailCache = new Map();

  function detailText(value) {
    return typeof value === 'string' ? value : '';
  }

  function detailNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    var number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function mapJobDetail(payload) {
    var job = payload && payload.job ? payload.job : payload;
    if (!job || job.id === null || job.id === undefined || job.id === '') {
      var invalid = new Error('详情接口没有返回岗位');
      invalid.status = 502;
      throw invalid;
    }
    var profile =
      job.company_profile && typeof job.company_profile === 'object' && job.company_profile.profile_status !== 'missing'
        ? job.company_profile
        : null;
    return {
      id: String(job.id),
      title: detailText(job.title),
      company: detailText(job.company),
      region: detailText(job.region),
      direction: detailText(job.direction),
      description: detailText(job.description),
      requirements: detailText(job.requirements),
      overview: detailText(job.overview),
      responsibilities: detailText(job.responsibilities),
      nice_to_have: detailText(job.nice_to_have),
      requirements_structured:
        job.requirements_structured && typeof job.requirements_structured === 'object'
          ? job.requirements_structured
          : null,
      salary_range: detailText(job.salary_range),
      valid_through: job.valid_through || null,
      sponsorship: detailText(job.sponsorship) || 'unknown',
      posted_at: job.posted_at || null,
      experience_text: detailText(job.experience_text),
      experience_min_years: detailNumber(job.experience_min_years),
      experience_max_years: detailNumber(job.experience_max_years),
      employment_type: detailText(job.employment_type),
      workplace_type: detailText(job.workplace_type),
      job_url: detailText(job.job_url),
      logo_url: detailText(job.logo_url),
      logo_fallback_url: detailText(job.logo_fallback_url),
      company_profile: profile,
      salary_benchmark:
        job.salary_benchmark && typeof job.salary_benchmark === 'object' ? job.salary_benchmark : null,
      field_evidence: job.field_evidence && typeof job.field_evidence === 'object' ? job.field_evidence : null,
      linkCheck: (payload && payload.linkCheck) || null,
    };
  }

  function jobDetail(id, options) {
    var key = String(id === null || id === undefined ? '' : id);
    var opts = options || {};
    if (!/^\d+$/.test(key)) {
      var invalid = new Error('岗位 ID 无效');
      invalid.status = 400;
      return Promise.reject(invalid);
    }
    var cached = jobDetailCache.get(key);
    if (cached && Date.now() - cached.at < JOB_DETAIL_TTL) return Promise.resolve(cached.data);
    return api('/api/jobs/' + encodeURIComponent(key), { signal: opts.signal })
      .then(function (response) {
        return response.json();
      })
      .then(function (payload) {
        var detail = mapJobDetail(payload);
        jobDetailCache.set(key, { at: Date.now(), data: detail });
        return detail;
      });
  }

  function clearJobDetailCache(id) {
    if (id === undefined || id === null) jobDetailCache.clear();
    else jobDetailCache.delete(String(id));
  }

  function refreshSavedKeys() {
    var keys = new Set();
    var ids = window.LXR.favoriteIds || new Set();
    (window.LXR.jobs || []).forEach(function (job) {
      if (ids.has(String(job.id))) keys.add(job.c + '|' + job.title);
    });
    window.LXR.savedKeys = keys;
  }

  function refreshIndex() {
    var idByKey = new Map();
    (window.LXR.jobs || []).forEach(function (job) {
      idByKey.set(job.c + '|' + job.title, job.id);
    });
    window.LXR.idByKey = idByKey;
    refreshSavedKeys();
  }

  function mapResume(resume) {
    var when = resume.updated_at || resume.created_at;
    var date = when ? new Date(when) : null;
    var upd = date && !Number.isNaN(date.getTime())
      ? date.getMonth() + 1 + ' 月 ' + date.getDate() + ' 日'
      : '未知';
    var segmentation = resume.segmentation && typeof resume.segmentation === 'object' ? resume.segmentation : null;
    var profile = resume.profile && typeof resume.profile === 'object' ? resume.profile : null;
    var intention = (profile && profile.intention) || {};
    return {
      id: 'r' + resume.id,
      name: resume.file_name || '简历 #' + resume.id,
      folder: 'f0',
      ver: resume.is_primary ? '主简历' : '原始简历',
      vnum: 1,
      size: '—',
      upd: upd,
      score: null,
      jobKey: null,
      job: '通用版',
      accept: null,
      realId: resume.id,
      // AI 选岗筛选条的默认值：只带和筛选直接相关的小字段，不把整份
      // profile 写进 localStorage（简历页会把 resumeItems 缓存成 resData）。
      match: {
        regions: Array.isArray(segmentation && segmentation.regions) ? segmentation.regions.slice(0, 8) : [],
        careerStage: (segmentation && segmentation.careerStage) || null,
        visaStatus: typeof intention.visaStatus === 'string' ? intention.visaStatus : '',
        roles: Array.isArray(intention.roles) ? intention.roles.slice(0, 4) : [],
      },
      // 详情页的匹配分只在「画像已确认」时请求：未确认时接口会 409，
      // 前端应当直接给引导而不是打一次必然失败的请求。
      confirmed: resume.processing_status === 'ready' && resume.segmentation_confirmed === true,
    };
  }

  function visaLabel(value) {
    var labels = {
      us_h1b: 'H-1B · 需要 sponsor',
      us_opt: 'F-1 OPT',
      us_stem_opt: 'F-1 STEM OPT',
      us_cpt: 'F-1 CPT',
      us_gc: '美国绿卡',
      us_citizen: '美国公民',
      uk_graduate: '英国 Graduate Route',
    };
    if (!value) return '';
    return labels[String(value).toLowerCase()] || String(value).replace(/_/g, ' ');
  }

  function resumeFacts(resume) {
    var info = resume.user_info || {};
    var profile = resume.profile || {};
    var education = (profile.education && profile.education[0]) || {};
    var intent = profile.intention || {};
    var account = window.LXR.profile || {};
    var regionLabels = {
      us: '美国',
      uk: '英国',
      ca: '加拿大',
      sg: '新加坡',
      au: '澳大利亚',
      de: '德国',
      nl: '荷兰',
      ie: '爱尔兰',
      jp: '日本',
      cn: '中国',
      hk: '中国香港',
    };
    var locations = (intent.locations || [])
      .map(function (code) {
        return regionLabels[String(code).toLowerCase()] || '';
      })
      .filter(Boolean);
    var skills = [];
    (info.skills || []).forEach(function (group) {
      String(group)
        .split(/[,;:]/)
        .forEach(function (part) {
          var token = part.trim();
          if (token && token.length <= 24 && skills.indexOf(token) < 0) skills.push(token);
        });
    });
    var accountMail = account.email || '';
    var mail = accountMail && !/@localhost$/.test(accountMail) ? accountMail : info.email || accountMail;
    return {
      name: account.displayName || info.name || '',
      mail: mail,
      school: info.school || education.school || '',
      major: [info.degree || education.degree, info.major || education.major].filter(Boolean).join(' · '),
      cohort: education.endYear ? education.endYear + ' 届' : '',
      visa: visaLabel(intent.visaStatus),
      loc: [info.region || '', locations.join(' / ')].filter(Boolean).join(' · '),
      type: 'Full-time',
      roles: (intent.roles || []).slice(0, 3),
      stack: skills.slice(0, 8),
      count: Object.keys(info).length,
    };
  }

  function mapMeProfile(resume) {
    var facts = resumeFacts(resume);
    return {
      name: facts.name,
      mail: facts.mail,
      school: facts.school,
      major: facts.major,
      cohort: facts.cohort,
      visa: facts.visa,
      loc: facts.loc,
      type: facts.type,
      roles: facts.roles,
      stack: facts.stack,
      fieldsCount: facts.count,
      upd: '来自简历',
    };
  }

  function uploadResume(file) {
    var form = new FormData();
    form.append('file', file, file.name);
    return api('/api/resume', { method: 'POST', body: form })
      .then(function (response) {
        return response.json();
      })
      .then(function (payload) {
        var resume = payload && payload.resume ? payload.resume : payload;
        if (!resume || !resume.id) throw new Error('上传接口未返回简历');
        return resume;
      });
  }

  function optimizeResume(payload) {
    return api('/api/ai/optimize', {
      method: 'POST',
      body: JSON.stringify(payload),
    }).then(function (response) {
      return response.json();
    });
  }

  function saveOptimization(optimizationId, resumeData, changeItems) {
    return api('/api/ai/optimize', {
      method: 'PATCH',
      body: JSON.stringify({ optimizationId: optimizationId, resumeData: resumeData, changeItems: changeItems }),
    }).then(function (response) {
      return response.json();
    });
  }

  function optimizeHistory(resumeId, jobId) {
    var params = new URLSearchParams();
    if (resumeId) params.set('resumeId', String(resumeId));
    if (jobId) params.set('jobId', String(jobId));
    return api('/api/ai/optimize?' + params.toString())
      .then(function (response) {
        return response.json();
      })
      .then(function (data) {
        return data.optimizations || [];
      });
  }

  function deleteResume(id) {
    return api('/api/resume/' + encodeURIComponent(id), { method: 'DELETE' }).then(function (response) {
      return response.json();
    });
  }

  /* ---------- 面试 SSE：/api/interview/chat 与 /api/interview/summary ---------- */

  // Reads one text/event-stream response and hands every parsed `data:` JSON
  // object to onEvent. Resolves when the stream closes. Malformed or partial
  // chunks are dropped instead of breaking the whole turn.
  function readSse(response, onEvent) {
    if (!response || !response.body || typeof response.body.getReader !== 'function') {
      return Promise.reject(new Error('当前浏览器不支持流式响应'));
    }
    var reader = response.body.getReader();
    var decoder = new TextDecoder('utf-8');
    var buffer = '';

    function emitBlock(block) {
      var lines = block.split('\n');
      var data = [];
      for (var i = 0; i < lines.length; i += 1) {
        var line = lines[i];
        if (!line || line.charAt(0) === ':') continue;
        if (line.indexOf('data:') !== 0) continue;
        data.push(line.slice(5).replace(/^ /, ''));
      }
      if (!data.length) return;
      var raw = data.join('\n');
      if (!raw || raw === '[DONE]') return;
      var payload;
      try {
        payload = JSON.parse(raw);
      } catch (e) {
        return;
      }
      if (payload && typeof onEvent === 'function') onEvent(payload);
    }

    function pump() {
      return reader.read().then(function (result) {
        if (result.done) {
          if (buffer.trim()) emitBlock(buffer);
          return;
        }
        buffer += decoder.decode(result.value, { stream: true });
        buffer = buffer.replace(/\r\n/g, '\n');
        var at;
        while ((at = buffer.indexOf('\n\n')) >= 0) {
          var block = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          emitBlock(block);
        }
        return pump();
      });
    }

    return pump();
  }

  // POSTs one interview payload and pumps the SSE events. Errors carry the
  // HTTP status plus the server's own `error` / `code` when present, so the
  // prototype can tell "只读代理 500" apart from a revision conflict.
  function ssePost(path, payload, onEvent, options) {
    var opts = options || {};
    var headers = new Headers({ 'Content-Type': 'application/json', Accept: 'text/event-stream' });
    var accessToken = token();
    if (accessToken) headers.set('Authorization', 'Bearer ' + accessToken);
    return fetch(apiUrl(path), {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(payload || {}),
      credentials: 'same-origin',
      signal: opts.signal,
    }).then(function (response) {
      if (response.status === 401) {
        location.href = loginUrl();
        throw new Error('登录已过期');
      }
      if (!response.ok) {
        return response.text().then(function (text) {
          var data = null;
          try {
            data = JSON.parse(text);
          } catch (e) {
            data = null;
          }
          var message = (data && (data.error || data.message)) || 'HTTP ' + response.status + ' ' + path;
          var error = new Error(message);
          error.status = response.status;
          if (data && data.code) error.code = data.code;
          // 429 的 Retry-After 交给调用方做倒计时，避免前端自己猜等待时间。
          var retryAfter = Number(response.headers.get('Retry-After'));
          if (Number.isFinite(retryAfter) && retryAfter > 0) error.retryAfter = retryAfter;
          throw error;
        });
      }
      var type = response.headers.get('content-type') || '';
      if (type && type.indexOf('text/event-stream') < 0) {
        return response.text().then(function (text) {
          var data = null;
          try {
            data = JSON.parse(text);
          } catch (e) {
            data = null;
          }
          var error = new Error((data && data.error) || '面试接口没有返回流式数据');
          error.status = response.status;
          if (data && data.code) error.code = data.code;
          throw error;
        });
      }
      return readSse(response, onEvent);
    });
  }

  function interviewChat(payload, onEvent, options) {
    return ssePost('/api/interview/chat', payload, onEvent, options);
  }

  function interviewSummary(sessionId, language, onEvent, options) {
    return ssePost(
      '/api/interview/summary',
      { sessionId: Number(sessionId), language: language === 'en' ? 'en' : 'zh' },
      onEvent,
      options
    );
  }

  /* ---------- AI 选岗：POST /api/ai/match（stream:true）----------
   * 服务端只发 `data:` 帧，事件类型在 payload.type 里：
   * stage / ranked / explanation / done / error。readSse 已经能拆，
   * 这里只做一次语义化的包装，选项透传 AbortController.signal。
   */
  function matchJobs(payload, onEvent, options) {
    return ssePost('/api/ai/match', payload, onEvent, options);
  }

  function waitForResume(id, onStatus) {
    var deadline = Date.now() + 120000;
    function poll() {
      return api('/api/resume')
        .then(function (response) {
          return response.json();
        })
        .then(function (data) {
          var list = data.resumes || [];
          var resume = list.filter(function (item) {
            return String(item.id) === String(id);
          })[0];
          if (!resume) throw new Error('未找到刚上传的简历');
          var status = resume.processing_status || '';
          if (onStatus) onStatus(status);
          if (status === 'ready' || status === 'needs_confirmation') return resume;
          if (status === 'failed') throw new Error(resume.processing_error || '简历解析失败');
          if (Date.now() > deadline) throw new Error('简历解析超时');
          return new Promise(function (resolve) {
            setTimeout(resolve, 1500);
          }).then(poll);
        });
    }
    return poll();
  }

  function loadCredits() {
    return api('/api/credits')
      .then(function (response) {
        return response.json();
      })
      .then(function (payload) {
        var data = payload && payload.data ? payload.data : payload;
        window.LXR.credits = data || null;
        window.LXR.creditsReady = true;
        emit('lxr:credits', { credits: window.LXR.credits });
        return data;
      })
      .catch(function (error) {
        console.warn('[LXR] credits unavailable', error);
        window.LXR.credits = null;
        window.LXR.creditsReady = false;
        emit('lxr:credits', { error: true });
        return null;
      });
  }

  function loadProfile() {
    return api('/api/account/profile')
      .then(function (response) {
        return response.json();
      })
      .then(function (payload) {
        window.LXR.profile = payload && payload.data ? payload.data : payload;
        emit('lxr:profile', { profile: window.LXR.profile });
        return window.LXR.profile;
      })
      .catch(function (error) {
        console.warn('[LXR] profile unavailable', error);
        window.LXR.profile = null;
        emit('lxr:profile', { error: true });
        return null;
      });
  }

  function loadResumes() {
    return api('/api/resume')
      .then(function (response) {
        return response.json();
      })
      .then(function (data) {
        var resumes = data.resumes || [];
        var items = resumes.map(mapResume);
        var primary = resumes.filter(function (resume) { return resume.is_primary; })[0] || resumes[0];
        window.LXR.resumeItems = items;
        window.LXR.meProfile = primary ? mapMeProfile(primary) : null;
        window.LXR.resumesReady = true;
        emit('lxr:resumes', { items: items, profile: window.LXR.meProfile });
        return items;
      })
      .catch(function (error) {
        console.warn('[LXR] resumes unavailable', error);
        window.LXR.resumeItems = [];
        window.LXR.resumesReady = false;
        emit('lxr:resumes', { error: true });
        return [];
      });
  }

  function loadFavorites() {
    return api('/api/favorites')
      .then(function (response) {
        return response.json();
      })
      .then(function (data) {
        var ids = new Set(
          (data.favorites || []).map(function (favorite) {
            return String(favorite.job_id);
          })
        );
        window.LXR.favoriteIds = ids;
        window.LXR.favoritesReady = true;
        refreshSavedKeys();
        emit('lxr:favorites', { ids: Array.from(ids) });
        return ids;
      })
      .catch(function (error) {
        console.warn('[LXR] favorites unavailable', error);
        window.LXR.favoriteIds = window.LXR.favoriteIds || new Set();
        refreshSavedKeys();
        emit('lxr:favorites', { error: true });
        return window.LXR.favoriteIds;
      });
  }

  function toggleFavorite(jobId, on) {
    return api('/api/favorites', {
      method: on ? 'POST' : 'DELETE',
      body: JSON.stringify({ job_id: Number(jobId) }),
    })
      .then(function (response) {
        return response.json();
      })
      .then(function () {
        if (on) window.LXR.favoriteIds.add(String(jobId));
        else window.LXR.favoriteIds.delete(String(jobId));
        refreshSavedKeys();
        return true;
      });
  }

  function jobParams(opts, offset) {
    opts = opts || {};
    var params = new URLSearchParams();
    params.set('page', '1');
    params.set('limit', String(PAGE_SIZE));
    params.set('summary', '1');
    if (offset) params.set('offset', String(offset));
    if (opts.search) params.set('search', String(opts.search));
    (opts.regions || []).forEach(function (region) {
      if (region) params.append('region', region);
    });
    (opts.directions || []).forEach(function (direction) {
      if (direction) params.append('direction', direction);
    });
    if (opts.sponsorship) params.set('sponsorship', opts.sponsorship);
    return params;
  }

  function queryJobs(opts) {
    opts = opts || {};
    var params = jobParams(opts, 0);
    return api('/api/jobs?' + params.toString())
      .then(function (response) {
        return response.json();
      })
      .then(function (data) {
        var jobs = (data.jobs || []).map(mapJob).filter(Boolean);
        var filters = {
          search: String(opts.search || '').trim(),
          regions: (opts.regions || []).filter(Boolean),
          directions: (opts.directions || []).filter(Boolean),
          sponsorship: opts.sponsorship || '',
        };
        var filtered =
          filters.search ||
          filters.regions.length ||
          filters.directions.length ||
          filters.sponsorship;
        if (!jobs.length && !filtered) throw new Error('接口未返回岗位');
        window.LRX_JOBS = jobs;
        window.LXR.jobs = jobs;
        window.LXR.raw = data;
        window.LXR.pagination = data.pagination || null;
        window.LXR.total = data.pagination ? data.pagination.total : jobs.length;
        window.LXR.query = filters.search;
        window.LXR.filters = filters;
        window.LXR.serverActive = Boolean(filtered);
        refreshIndex();
        return { jobs: jobs, total: window.LXR.total };
      });
  }

  function loadMore() {
    var current = window.LXR.jobs || [];
    var total = window.LXR.total || 0;
    if (current.length > 0 && current.length >= total) {
      return Promise.resolve({ added: 0, total: total });
    }
    var filters = window.LXR.filters || {};
    var params = jobParams(
      {
        search: window.LXR.query,
        regions: filters.regions || [],
        directions: filters.directions || [],
        sponsorship: filters.sponsorship || '',
      },
      current.length
    );
    return api('/api/jobs?' + params.toString())
      .then(function (response) {
        return response.json();
      })
      .then(function (data) {
        var incoming = (data.jobs || []).map(mapJob).filter(Boolean);
        var seen = new Set(current.map(function (job) { return job.id; }));
        var added = incoming.filter(function (job) {
          if (seen.has(job.id)) return false;
          seen.add(job.id);
          return true;
        });
        Array.prototype.push.apply(current, added);
        if (incoming.length < PAGE_SIZE) {
          window.LXR.total = current.length;
        } else if (data.pagination) {
          window.LXR.total = data.pagination.total;
        }
        refreshIndex();
        return { added: added.length, total: window.LXR.total };
      });
  }

  function loadJobs(query) {
    return queryJobs({ search: query || '' });
  }

  function searchJobs(query) {
    var filters = window.LXR.filters || {};
    return queryJobs({
      search: String(query || '').trim(),
      regions: filters.regions || [],
      directions: filters.directions || [],
      sponsorship: filters.sponsorship || '',
    });
  }

  function loadApp() {
    if (appLoaded) return;
    appLoaded = true;
    // Never block the shell on data: the static HTML already contains the
    // navigation + view chrome, and app.js paints its skeleton immediately.
    hideOverlay();
    var script = document.createElement('script');
    script.src = '/app.js';
    script.onload = function () {
      window.LXR.appReady = true;
      // A fast jobs failure may already have painted the error overlay; never
      // let app.js finishing its own load erase that error.
      if (!window.LXR.jobsError) hideOverlay();
      emit('lxr:app', { ready: true });
    };
    script.onerror = function () {
      fail(new Error('app.js 加载失败'));
    };
    document.body.appendChild(script);
  }

  // Snapshot handed to app.js on `lxr:bootstrap`. The same values stay on
  // window.LXR, so a late listener can rebuild state from LXR alone.
  function bootstrapPayload() {
    return {
      at: Date.now(),
      jobs: window.LXR.jobs,
      jobsReady: window.LXR.jobsReady === true,
      jobsError: window.LXR.jobsError || null,
      total: window.LXR.total,
      favoritesReady: window.LXR.favoritesReady === true,
      favoriteIds: Array.from(window.LXR.favoriteIds || []),
      profile: window.LXR.profile,
      credits: window.LXR.credits,
      creditsReady: window.LXR.creditsReady === true,
      resumeItems: window.LXR.resumeItems,
      meProfile: window.LXR.meProfile,
      resumesReady: window.LXR.resumesReady === true,
    };
  }

  // Jobs gate the list. Favorites / profile / credits / resumes load in
  // parallel and only refresh their own slice when they land.
  function startData() {
    var jobs = loadJobs('')
      .then(function (result) {
        window.LXR.jobsReady = true;
        window.LXR.jobsError = null;
        hideOverlay();
        emit('lxr:jobs', { jobs: window.LXR.jobs, total: window.LXR.total });
        return result;
      })
      .catch(function (error) {
        window.LXR.jobsReady = false;
        window.LXR.jobsError = error;
        emit('lxr:jobs', { error: true, message: error && error.message ? error.message : '岗位加载失败' });
        throw error;
      });

    var rest = Promise.all([loadFavorites(), loadProfile(), loadCredits(), loadResumes()]);

    return Promise.all([jobs, rest])
      .then(function () {
        window.LXR.bootstrap = bootstrapPayload();
        emit('lxr:bootstrap', window.LXR.bootstrap);
      })
      .catch(function (error) {
        window.LXR.bootstrap = bootstrapPayload();
        emit('lxr:bootstrap', window.LXR.bootstrap);
        fail(error);
      });
  }

  function retryBoot() {
    showOverlay('正在加载岗位…');
    if (!appLoaded) loadApp();
    startData();
  }

  function boot() {
    loadApp();
    startData();
  }

  window.LXR = {
    api: api,
    token: token,
    mapJob: mapJob,
    jobDetail: jobDetail,
    clearJobDetailCache: clearJobDetailCache,
    searchJobs: searchJobs,
    filterJobs: queryJobs,
    loadMore: loadMore,
    toggleFavorite: toggleFavorite,
    favorites: loadFavorites,
    resumes: loadResumes,
    uploadResume: uploadResume,
    waitForResume: waitForResume,
    deleteResume: deleteResume,
    optimizeResume: optimizeResume,
    saveOptimization: saveOptimization,
    optimizeHistory: optimizeHistory,
    readSse: readSse,
    interviewChat: interviewChat,
    interviewSummary: interviewSummary,
    matchJobs: matchJobs,
    mapResumeFacts: resumeFacts,
    resumeItems: [],
    resumesReady: false,
    profile: null,
    meProfile: null,
    credits: null,
    creditsReady: false,
    refreshCredits: loadCredits,
    favoriteIds: new Set(),
    favoritesReady: false,
    savedKeys: new Set(),
    idByKey: new Map(),
    jobs: null,
    raw: null,
    pagination: null,
    total: null,
    query: '',
    filters: { regions: [], directions: [], sponsorship: '' },
    serverActive: false,
    jobsReady: false,
    jobsError: null,
    appReady: false,
    bootstrap: null,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
