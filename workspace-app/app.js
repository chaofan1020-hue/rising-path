
(function(){
  "use strict";

  /* ==================================================== 数据 */
  /* 岗位源：assets/liorvix-jobs-data.js 由真实抓取数据（2026-12-03）筛出，
     文件缺失时退回下面的内联演示数据，页面不会白屏 */
  var JOBS_DEMO = [
    {c:"Volt Robotics",i:"V",title:"Software Engineer, Robotics Simulation",ind:"AI · Public",
     city:"Palo Alto, CA",region:"US",fn:"Software",mode:"Onsite",level:"Entry",exp:"1+ 年",pay:160,payText:"$140K–$180K / yr",
     ago:60,fresh:true,visa:true,tags:["early","alum"]},
    {c:"Aurora Bank",i:"A",title:"Quant Analyst, 2027 Summer Intern",ind:"Banking · Public",
     city:"Toronto, ON",region:"CA",fn:"Data",mode:"Hybrid",level:"New Grad",exp:"0 年",pay:0,payText:"CAD 45 / hr",
     ago:130,fresh:true,visa:true,tags:["early"]},
    {c:"Meridian Health",i:"M",title:"Data Engineer, Clinical Pipeline",ind:"Healthcare · Series C",
     city:"Boston, MA",region:"US",fn:"Data",mode:"Onsite",level:"Entry",exp:"1+ 年",pay:150,payText:"$135K–$165K / yr",
     ago:190,fresh:true,visa:true,tags:["alum"]},
    {c:"Maple Digital",i:"M",title:"Product Designer, New Grad 2027",ind:"E-commerce · Series B",
     city:"Vancouver, BC",region:"CA",fn:"Product",mode:"Hybrid",level:"New Grad",exp:"0 年",pay:62,payText:"CAD 85K / yr",
     ago:250,fresh:true,visa:false,tags:["early"]},
    {c:"Kestrel",i:"K",title:"Software Engineer, Payments",ind:"Fintech · Series C",
     city:"London, UK",region:"UK",fn:"Software",mode:"Hybrid",level:"Mid",exp:"3+ 年",pay:105,payText:"£72K–£88K / yr",
     ago:320,fresh:true,visa:true,tags:["early"]},
    {c:"Tidemark",i:"T",title:"Data Analyst, Growth",ind:"Analytics · Series A",
     city:"Singapore",region:"SG",fn:"Data",mode:"Onsite",level:"Entry",exp:"1+ 年",pay:62,payText:"SGD 84K / yr",
     ago:380,fresh:true,visa:true,tags:[]},
    {c:"Paper & Press",i:"P",title:"Brand Designer（中文团队）",ind:"Media · Startup",
     city:"Remote, Global",region:"Remote",fn:"Product",mode:"Remote",level:"Mid",exp:"2+ 年",pay:0,payText:"面议",
     ago:420,fresh:false,visa:true,tags:[]},
    {c:"Helio Labs",i:"H",title:"Software Development Engineer I, Annapurna",ind:"Advertising · AI · Public",
     city:"Austin, TX",region:"US",fn:"Software",mode:"Onsite",level:"New Grad",exp:"0+ 年",pay:129,payText:"$129K / yr",
     ago:660,fresh:false,visa:true,tags:["alum","early"]},
    {c:"Nacorp",i:"N",title:"应用人工智能工程师",ind:"Enterprise Software · Series C",
     city:"Arlington, VA",region:"US",fn:"AI",mode:"Hybrid",level:"Senior",exp:"5+ 年",pay:0,payText:"面议",
     ago:900,fresh:false,visa:false,tags:[]},
    {c:"Wordware",i:"W",title:"高级应用人工智能工程师",ind:"AI Tooling · Series B",
     city:"San Francisco, CA",region:"US",fn:"AI",mode:"Onsite",level:"Senior",exp:"4+ 年",pay:210,payText:"$180K–$240K / yr",
     ago:1080,fresh:false,visa:true,tags:[]},
    {c:"Kirin Systems",i:"K",title:"嵌入式软件工程师",ind:"Hardware · Public",
     city:"Tokyo, JP",region:"JP",fn:"Software",mode:"Onsite",level:"Mid",exp:"3+ 年",pay:62,payText:"¥7.2M–¥9.6M / yr",
     ago:1200,fresh:false,visa:false,tags:[]},
    {c:"interface.ai",i:"I",title:"应用人工智能工程师，业务自动化",ind:"Conversational AI · Startup",
     city:"San Francisco, CA",region:"US",fn:"AI",mode:"Hybrid",level:"Mid",exp:"4+ 年",pay:170,payText:"$150K–$190K / yr",
     ago:1560,fresh:false,visa:false,tags:[]},
    {c:"云图智能",i:"云",title:"推荐算法工程师",ind:"AI · Series B",
     city:"上海, CN",region:"CN",fn:"AI",mode:"Hybrid",level:"Mid",exp:"3+ 年",pay:58,payText:"¥420K / yr",
     ago:1800,fresh:false,visa:true,tags:[]},
    {c:"Radian",i:"R",title:"人工智能工程师",ind:"Fintech · Series D",
     city:"Los Angeles, CA",region:"US",fn:"AI",mode:"Hybrid",level:"Mid",exp:"4+ 年",pay:185,payText:"$160K–$210K / yr",
     ago:2280,fresh:false,visa:false,tags:[]},
    {c:"Bergwerk Studio",i:"B",title:"UX Researcher",ind:"Design Studio · Boutique",
     city:"Berlin, DE",region:"DE",fn:"Product",mode:"Hybrid",level:"Entry",exp:"1+ 年",pay:66,payText:"€58K–€66K / yr",
     ago:2700,fresh:false,visa:true,tags:[]},
    {c:"Cedar Analytics",i:"C",title:"Data Scientist, Pricing & Optimization",ind:"SaaS · Series B",
     city:"Seattle, WA",region:"US",fn:"Data",mode:"Hybrid",level:"Mid",exp:"3+ 年",pay:185,payText:"$155K–$185K / yr",
     ago:3120,fresh:false,visa:true,tags:["early"]},
    {c:"Northwind",i:"N",title:"Frontend Engineer, Design System",ind:"Developer Tools · Startup",
     city:"Remote, US",region:"Remote",fn:"Software",mode:"Remote",level:"Mid",exp:"2+ 年",pay:175,payText:"$145K–$175K / yr",
     ago:4320,fresh:false,visa:false,tags:[]},
    {c:"Quanta Search",i:"Q",title:"ML Engineer, Search Ranking",ind:"Search · Series C",
     city:"Mountain View, CA",region:"US",fn:"AI",mode:"Onsite",level:"Senior",exp:"4+ 年",pay:220,payText:"$170K–$220K / yr",
     ago:4800,fresh:false,visa:true,tags:[]},
    {c:"Ledgerly",i:"L",title:"Backend Engineer, Payments Platform",ind:"Fintech · Series D",
     city:"New York, NY",region:"US",fn:"Software",mode:"Onsite",level:"Mid",exp:"3+ 年",pay:200,payText:"$160K–$200K / yr",
     ago:5640,fresh:false,visa:true,tags:["alum"]},
    {c:"Skyline",i:"S",title:"DevOps Engineer, Cloud Infrastructure",ind:"Cloud Infra · Public",
     city:"Denver, CO",region:"US",fn:"Infra",mode:"Hybrid",level:"Mid",exp:"3+ 年",pay:180,payText:"$150K–$180K / yr",
     ago:7080,fresh:false,visa:false,tags:["early"]},
    {c:"Bloomstack",i:"B",title:"Product Engineer, Growth Experiments",ind:"Consumer SaaS · Startup",
     city:"Remote, US",region:"Remote",fn:"Product",mode:"Remote",level:"New Grad",exp:"0 年",pay:165,payText:"$130K–$165K / yr",
     ago:8400,fresh:false,visa:false,tags:["early"]},
    {c:"Orbital Dynamics",i:"O",title:"Hardware Engineer, Satellite Bus",ind:"Space · Series A",
     city:"Toulouse, FR",region:"FR",fn:"Infra",mode:"Onsite",level:"Entry",exp:"1+ 年",pay:58,payText:"€46K–€58K / yr",
     ago:9600,fresh:false,visa:false,tags:["early"]}
  ];

  var JOBS = (window.LRX_JOBS && window.LRX_JOBS.length) ? window.LRX_JOBS : JOBS_DEMO;

  /* 地区 / 技能这两个维度直接由数据长出来：数据集里有什么，筛选里就有什么 */
  var REGION_LABEL = {"US":"美国","CA":"加拿大","GB":"英国","UK":"英国","SG":"新加坡","JP":"日本",
    "CN":"中国","DE":"德国","FR":"法国","AU":"澳大利亚","IN":"印度","TW":"中国台湾","HK":"中国香港",
    "IE":"爱尔兰","NL":"荷兰","Remote":"远程","KR":"韩国","IL":"以色列","AE":"阿联酋","BR":"巴西",
    "MX":"墨西哥","ZA":"南非","ES":"西班牙","IT":"意大利","SE":"瑞典","CH":"瑞士","PL":"波兰",
    "TR":"土耳其","ID":"印尼","MY":"马来西亚","TH":"泰国","VN":"越南","PH":"菲律宾","NZ":"新西兰",
    "Other":"其他"};
  var FL = {
    region:{},
    fn:{"Software":"软件工程","AI":"AI / ML","Data":"数据","Infra":"基础设施","Product":"产品 / 设计","Other":"其他"},
    level:{"New Grad":"New Grad","Entry":"初级","Mid":"中级","Senior":"高级","未标注":"未标注"},
    mode:{"Remote":"Remote","Hybrid":"Hybrid","Onsite":"Onsite","未标注":"未标注"},
    skills:{}
  };
  (function buildDims(){
    var rc = {}, sc = {};
    JOBS.forEach(function(j){
      if(j.region) rc[j.region] = (rc[j.region]||0)+1;
      (j.skills||[]).forEach(function(s){ sc[s] = (sc[s]||0)+1; });
    });
    Object.keys(rc).sort(function(a,b){ return rc[b]-rc[a]; }).forEach(function(k){
      FL.region[k] = REGION_LABEL[k] || k;
    });
    Object.keys(sc).sort(function(a,b){ return sc[b]-sc[a]; }).slice(0,12).forEach(function(k){
      FL.skills[k] = k;
    });
  })();
  var FLABEL = {region:"地区",fn:"职能",level:"届别",mode:"工作方式",skills:"技能"};
  var FN_DIRECTION = {"Software":"SDE","AI":"ML/AI","Data":"Data","Product":"PM","Infra":"Infra"};
  var SORTS = [{k:"match",t:"匹配度优先"},{k:"new",t:"最新发布"},{k:"fresh",t:"今日新增优先"},{k:"pay",t:"薪资从高到低"}];

  /* ==================================================== 状态 */
  var K_ATS='lrx_app_ats', K_MOCK='lrx_app_mock', K_SAVED='lrx_app_saved', K_OPT='lrx_app_opt', K_READ='lrx_app_read';
  var K_PTS='lrx_app_pts', K_PLOG='lrx_app_plog', K_MRES='lrx_app_mockres', K_SET='lrx_app_set';
  /* AI 选岗返回的岗位卡：只为「队列/详情/收藏」这几个既有入口服务，
     不并进 JOBS，避免匹配结果污染岗位列表。 */
  var K_MATCH_CARDS='lrx_app_matchcards';
  function lsGet(k,d){ try{ var v=localStorage.getItem(k); return v?JSON.parse(v):d; }catch(e){ return d; } }
  function lsSet(k,v){ try{ localStorage.setItem(k,JSON.stringify(v)); }catch(e){} }

  var QUE = {ats: lsGet(K_ATS,[]), mock: lsGet(K_MOCK,[])};
  var saved = new Set(lsGet(K_SAVED,[]));
  /* 服务端收藏是准绳；本地只读模式下保留本机收藏，避免刷新丢失 */
  if(window.LXR && LXR.favoritesReady){
    if(location.hostname === 'localhost' || location.hostname === '127.0.0.1'){
      (LXR.savedKeys || new Set()).forEach(function(k){ saved.add(k); });
    } else {
      saved = new Set(LXR.savedKeys || []);
    }
    lsSet(K_SAVED, Array.from(saved));
  }
  var opt = new Set(lsGet(K_OPT,[]));
  var K_REAL_ATS = 'lrx_app_atsreal';
  var REAL_ATS = lsGet(K_REAL_ATS, null) || {};
  var mres = lsGet(K_MRES,{}) || {};
  /* 下线岗位：真实环境由岗位源同步，这里不再种演示数据。
     旧版本曾把两条假岗位写进 lrx_app_off，读到时过滤掉；用户真实的下线记录保持不动。 */
  var K_OFF='lrx_app_off';
  var OFF_DEMO_KEYS = ['Aurora Bank|Quant Analyst, 2027 Summer Intern',
                       'Volt Robotics|Software Engineer, Robotics Simulation'];
  var offSeedRaw = lsGet(K_OFF, null);
  var offSeed = Array.isArray(offSeedRaw)
    ? offSeedRaw.filter(function(k){ return OFF_DEMO_KEYS.indexOf(k) < 0; })
    : [];
  if(!Array.isArray(offSeedRaw) || offSeed.length !== offSeedRaw.length) lsSet(K_OFF, offSeed);
  var offJobs = new Set(offSeed);
  var MATCH_CARDS = lsGet(K_MATCH_CARDS, {}) || {};

  /* 积分：默认 1000，ATS −10 / Mock −20 */
  var PTS_COST = {ats:10, mock:20};
  var PTS = lsGet(K_PTS, null);
  var PLOG = lsGet(K_PLOG, null);
  if(PTS===null || !PLOG){
    PTS = 1000;
    PLOG = [{ ts:Date.now(), kind:'gift', cost:-1000, bal:1000, job:'注册赠送', c:'Liorvix' }];
    lsSet(K_PTS, PTS); lsSet(K_PLOG, PLOG);
  }
  /* 服务端积分可用时，用真实余额与流水覆盖演示 1000 分 */
  if(window.LXR && LXR.creditsReady && LXR.credits) applyCredits(LXR.credits);
  function applyCredits(credits){
    if(!credits) return;
    var METRIC_LABEL = {resume_parse:'简历解析', resume_optimize:'简历优化', resume_score:'简历评分',
      ai_match:'AI 选岗', interview_turn:'AI 模拟面试', asr_minutes:'语音识别', tts_minutes:'语音合成',
      application_profile:'求职档案', application_prefill:'网申预填', career_plan_refine:'求职规划',
      networking_recommendation:'Networking 建议'};
    PTS = Number(credits.balance) || 0;
    PLOG = (credits.ledger || []).map(function(entry){
      var delta = Number(entry.delta) || 0;
      var metric = String(entry.metric || '');
      var label = METRIC_LABEL[metric] || (entry.entry_type==='grant' ? '注册赠送' : '积分变动');
      var kind = entry.entry_type==='grant' ? 'gift' : /interview/.test(metric) ? 'mock' : /optimi|score/.test(metric) ? 'ats' : 'other';
      return { ts: entry.created_at ? new Date(entry.created_at).getTime() : Date.now(),
               kind: kind, cost: -delta, bal: Number(entry.balance_after) || 0,
               job: entry.entry_type==='grant' ? '注册赠送' : (entry.reason || label),
               c: '', label: label };
    });
    lsSet(K_PTS, PTS); lsSet(K_PLOG, PLOG);
    if(typeof $ === 'function' && $('#ptsBal')) renderPoints();
  }
  var readMsg = new Set(lsGet(K_READ,[]));

  var S = {q:'', tab:'all', sort:'new', region:[], fn:[], level:[], mode:[], skills:[], payMin:0, payMax:0, postMin:0, postMax:0, auto:false, loose:true, visa:false, page:1};
  var PER = 10;
  var searchSeq = 0;
  var lastSig = '';
  function filterSig(){
    return [S.q,S.tab,S.sort,S.region.join(','),S.fn.join(','),S.level.join(','),S.mode.join(','),
            S.skills.join(','),S.payMin,S.payMax,S.postMin,S.postMax,S.loose?1:0,S.visa?1:0].join('|');
  }
  /* 筛选条件落盘：刷新、切页回来都还是这套条件 */
  var K_FILTER = 'lrx_app_filters';
  function saveFilters(){
    lsSet(K_FILTER, {q:S.q, tab:S.tab, sort:S.sort, region:S.region, fn:S.fn, level:S.level,
      mode:S.mode, skills:S.skills, payMin:S.payMin, payMax:S.payMax, postMin:S.postMin, postMax:S.postMax, auto:S.auto, loose:S.loose, visa:S.visa});
  }
  function loadFilters(){
    var f = lsGet(K_FILTER, null); if(!f) return;
    ['q','tab','sort','region','fn','level','mode','skills','payMin','payMax','postMin','postMax','auto','loose','visa'].forEach(function(k){
      if(f[k] !== undefined && f[k] !== null) S[k] = f[k];
    });
    if(!Array.isArray(S.skills)) S.skills = [];
    if(S.tab !== 'saved') S.tab = 'all';
    S.visa = !!S.visa;
    ['payMin','payMax','postMin','postMax'].forEach(function(k){ S[k] = Math.max(0, Number(S[k]) || 0); });
    var qi = $('#q'); if(qi && S.q) qi.value = S.q;
  }
  var PAY_MAX = 400, PAY_STEP = 5;   /* 年薪区间：千美元/年，0 = 不限 */
  var POST_MAX = 30;                 /* 发布时间区间：天，0 = 不限 */
  function payRangeText(){
    var lo = S.payMin, hi = S.payMax;
    if(!lo && !hi) return '不限';
    if(lo && hi)   return '$'+lo+'K – $'+hi+'K';
    if(lo)         return '≥ $'+lo+'K';
    return '≤ $'+hi+'K';
  }
  function postRangeText(){
    var lo = S.postMin, hi = S.postMax;
    if(!lo && !hi) return '不限';
    if(!lo)        return '最近 '+hi+' 天内';
    if(!hi)        return lo+' 天前及更早';
    return lo+'–'+hi+' 天前';
  }
  var view = 'jobs';
  var askCtx = null;
  var runCtx = {ats:null, mock:null};
  /* 岗位详情抽屉：同一时刻只允许一个请求在飞；关闭时 abort 掉未完成的读取 */
  var jobCtx = null;
  var jobSeq = 0;
  var JOB_SKELETON_DELAY = 600;
  /* 相似岗位 / 异步链接复检：复检同一 id 每会话只触发一次（30s 防抖在服务端） */
  var JD_SIMILAR_LIMIT = 6;
  var JD_VERIFY_DELAY = 1500;
  var jdVerifiedIds = {};

  var $ = function(s){ return document.querySelector(s); };
  var $$ = function(s){ return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var key = function(j){ return j.c+'|'+j.title; };
  function esc(s){ return String(s).replace(/[&<>"]/g,function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }

  /* 图标 */
  var SV = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">';
  var IC = {
    pin:   SV + '<path d="M12 21.2c4.2-4.5 7-8.2 7-11.6a7 7 0 1 0-14 0c0 3.4 2.8 7.1 7 11.6Z"/><circle cx="12" cy="9.6" r="2.6"/></svg>',
    brief: SV + '<rect x="2.8" y="7.2" width="18.4" height="13" rx="2.6"/><path d="M9 7.2V5.6A1.6 1.6 0 0 1 10.6 4h2.8A1.6 1.6 0 0 1 15 5.6v1.6"/><path d="M2.8 12.4h18.4"/></svg>',
    pay:   SV + '<rect x="2.5" y="6.4" width="19" height="11.2" rx="2.6"/><circle cx="12" cy="12" r="2.5"/><path d="M6.2 9.4v5.2M17.8 9.4v5.2"/></svg>',
    cap:   SV + '<path d="M2.6 8.6 12 4.2l9.4 4.4L12 13 2.6 8.6Z"/><path d="M6.6 10.8V15c0 1.6 2.4 2.8 5.4 2.8s5.4-1.2 5.4-2.8v-4.2"/><path d="M21.4 8.6v4.4"/></svg>',
    doc:   SV + '<path d="M14.2 3.2H7.4a2.2 2.2 0 0 0-2.2 2.2v13.2a2.2 2.2 0 0 0 2.2 2.2h9.2a2.2 2.2 0 0 0 2.2-2.2V8.6Z"/><path d="M14.2 3.2v5.4h4.6"/><path d="m9.4 14.6 1.9 1.9 3.4-3.8"/></svg>',
    scan:  SV + '<path d="M4 8.4V6.4A2.4 2.4 0 0 1 6.4 4h2M15.6 4h2A2.4 2.4 0 0 1 20 6.4v2M20 15.6v2a2.4 2.4 0 0 1-2.4 2.4h-2M8.4 20h-2A2.4 2.4 0 0 1 4 17.6v-2"/><path d="m9.2 11.8 2 2 3.6-4"/></svg>',
    spark: SV + '<path d="M10.6 3.2 12.4 8l4.8 1.8-4.8 1.8-1.8 4.8-1.8-4.8L4 9.8 8.8 8Z"/><path d="m17.8 14.4.9 2.3 2.3.9-2.3.9-.9 2.3-.9-2.3-2.3-.9 2.3-.9Z"/></svg>',
    chat:  SV + '<path d="M20.6 11.7c0 4-3.85 7.2-8.6 7.2-1.1 0-2.2-.18-3.2-.5L4 20.4l1.45-3.6A6.9 6.9 0 0 1 3.4 11.7c0-4 3.85-7.2 8.6-7.2s8.6 3.2 8.6 7.2Z"/></svg>',
    mic:   SV + '<rect x="9" y="2.6" width="6" height="10.4" rx="3"/><path d="M6 11a6 6 0 0 0 12 0"/><path d="M12 17v4M9 21h6"/></svg>',
    heart: SV + '<path d="M12 20.3 4.9 13.2a4.7 4.7 0 0 1 6.6-6.6l.5.5.5-.5a4.7 4.7 0 0 1 6.6 6.6Z"/></svg>',
    trash: SV + '<path d="M4 7h16M9.5 7V4.8h5V7M6.6 7l.9 12.2h9l.9-12.2"/></svg>',
    play:  SV + '<path d="m8 5 11 7-11 7Z"/></svg>',
    clock: SV + '<circle cx="12" cy="12" r="8.6"/><path d="M12 7.2V12l3.2 1.9"/></svg>',
    grid:  SV + '<rect x="3.4" y="3.4" width="7" height="7" rx="2"/><rect x="13.6" y="3.4" width="7" height="7" rx="2"/><rect x="3.4" y="13.6" width="7" height="7" rx="2"/><rect x="13.6" y="13.6" width="7" height="7" rx="2"/></svg>',
    chk:   SV + '<path d="m4.8 12.6 4.6 4.6L19.4 6.6"/></svg>'
  };

  var MFN = {Software:"软件工程", AI:"人工智能", Product:"产品", Infra:"基础设施", Data:"数据", Other:"其他"};
  function ago(m){
    if(m<60) return m+' 分钟前';
    var h=Math.round(m/60); if(h<24) return h+' 小时前';
    var d=Math.round(h/24); if(d===1) return '昨天'; if(d<7) return d+' 天前';
    return Math.round(d/7)+' 周前';
  }
  function findJob(k){
    for(var i=0;i<JOBS.length;i++){ if(key(JOBS[i])===k) return JOBS[i]; }
    /* 选岗结果里的岗位不在当前列表页时，仍要能被 ATS/Mock 队列认出来 */
    return MATCH_CARDS[k] || null;
  }

  /* ==================================================== 岗位搜索 */
  /* 当前标签页的底稿：推荐 / 收藏 */
  function baseList(){
    var l = JOBS.slice();
    if(S.tab==='saved') l = l.filter(function(j){ return isSaved(key(j)); });
    return l;
  }
  /* 单条岗位是否命中筛选；skip 用来在统计某个维度的选项数量时先忽略该维度
     工作方式 / 薪资这两项数据常年缺失：开着「宽松」时，缺值的岗位不淘汰，
     只是沉到列表底部、在卡片上标「待确认」 */
  function matchJob(j, skip, skipServer){
    if(!skipServer && S.visa && !j.visa) return false;
    if(!skipServer && skip!=='region' && S.region.length && S.region.indexOf(j.region)<0) return false;
    if(!skipServer && skip!=='fn'     && S.fn.length     && S.fn.indexOf(j.fn)<0)           return false;
    if(skip!=='level'  && S.level.length  && S.level.indexOf(j.level)<0)     return false;
    if(skip!=='mode'   && S.mode.length   && S.mode.indexOf(j.mode)<0 && !looseOk(j,'mode')) return false;
    if(skip!=='skills' && S.skills.length && !hasSkill(j, S.skills))          return false;
    if(skip!=='payMin' && (S.payMin || S.payMax) && !payHit(j) && !looseOk(j,'pay')) return false;
    if(skip!=='posted' && (S.postMin || S.postMax) && !postHit(j))            return false;
    return true;
  }
  /* 年薪区间命中：没写薪资的岗位只有开了「缺字段也展示」才放行 */
  function payHit(j){
    if(!S.payMin && !S.payMax) return true;
    if(!j.pay) return false;
    if(S.payMin && j.pay < S.payMin) return false;
    if(S.payMax && j.pay > S.payMax) return false;
    return true;
  }
  /* 发布时间区间命中：按天计算，0 = 不限 */
  function postHit(j){
    if(!S.postMin && !S.postMax) return true;
    var day = (j.ago || 0) / 1440;
    if(S.postMin && day < S.postMin) return false;
    if(S.postMax && day > S.postMax) return false;
    return true;
  }
  /* 缺值且宽松开启 → 当作「待确认」放行 */
  function looseOk(j, dim){
    if(!S.loose) return false;
    if(dim === 'mode') return j.mode === '未标注';
    if(dim === 'pay')  return !j.pay;
    return false;
  }
  /* 只靠宽松条件进来的岗位排到后面，标 0 的是严格命中 */
  function softRank(j){
    var n = 0;
    if(S.mode.length && S.mode.indexOf(j.mode)<0) n++;
    if((S.payMin || S.payMax) && !payHit(j)) n++;
    return n;
  }
  function hasSkill(j, list){
    var sk = j.skills || [];
    for(var i=0;i<sk.length;i++){ if(list.indexOf(sk[i])>-1) return true; }
    return false;
  }
  function matchOpt(j, field, v){
    if(field==='region') return j.region===v;
    if(field==='fn')     return j.fn===v;
    if(field==='level')  return j.level===v;
    if(field==='mode')   return j.mode===v;
    if(field==='skills') return hasSkill(j, [v]);
    if(field==='payMin') return payHit(j);
    if(field==='posted') return postHit(j);
    return true;
  }
  function matchQuery(j){
    var q = S.q.trim().toLowerCase();
    if(!q) return true;
    /* 服务端已经按关键词筛过这一页，别再用本地字段二次裁剪 */
    if(window.LXR && LXR.query && LXR.query === q) return true;
    var hay = j.title+' '+j.c+' '+j.city+' '+j.ind+' '+(j.skills||[]).join(' ');
    return hay.toLowerCase().indexOf(q)>-1;
  }
  function countFor(field, v){
    if(window.LXR && LXR.serverActive) return null;
    return baseList().filter(function(j){ return matchQuery(j) && matchJob(j, field) && matchOpt(j, field, v); }).length;
  }
  function jobFiltered(){
    var l = baseList();
    l = l.filter(matchQuery);
    var skipServer = !!(window.LXR && LXR.serverActive);
    l = l.filter(function(j){ return matchJob(j, null, skipServer); });
    /* 下线岗位：只有收藏 / ATS / Mock 里还留着的才展示，其余从推荐里拿掉 */
    l = l.filter(function(j){
      var k = key(j);
      return !offJobs.has(k) || isSaved(k) || isOpt(k) || inQueue('ats',k) || inQueue('mock',k);
    });
    /* 列表不再本地算匹配分：旧的「匹配度优先」已停用（见 renderJobs 的排序菜单提示），
       这里只保留服务端能给出的排序口径。 */
    if(S.sort==='new')        l.sort(function(a,b){ return a.ago-b.ago; });
    if(S.sort==='fresh')      l.sort(function(a,b){ return (b.fresh?1:0)-(a.fresh?1:0) || a.ago-b.ago; });
    if(S.sort==='pay')        l.sort(function(a,b){ return (b.pay||-1)-(a.pay||-1); });
    l.sort(function(a,b){ return softRank(a)-softRank(b); });
    l.sort(function(a,b){ return (offJobs.has(key(a))?1:0) - (offJobs.has(key(b))?1:0); });
    return l;
  }

  /* ---------- 筛选：条件摘要条 + 抽屉 ---------- */
  function activeFilters(){
    var out = [];
    S.region.forEach(function(v){ if(FL.region[v]) out.push({f:'region', v:v, g:'地区', t:FL.region[v]}); });
    S.fn.forEach(function(v){ if(FL.fn[v]) out.push({f:'fn', v:v, g:'方向', t:FL.fn[v]}); });
    S.level.forEach(function(v){ if(FL.level[v]) out.push({f:'level', v:v, g:'届别', t:FL.level[v]}); });
    S.mode.forEach(function(v){ if(FL.mode[v]) out.push({f:'mode', v:v, g:'方式', t:FL.mode[v]}); });
    S.skills.forEach(function(v){ if(FL.skills[v]) out.push({f:'skills', v:v, g:'技能', t:v}); });
    if(S.payMin || S.payMax) out.push({f:'payRange', v:'1', g:'薪资', t:payRangeText()});
    if(S.postMin || S.postMax) out.push({f:'postRange', v:'1', g:'时间', t:postRangeText()});
    if(S.visa) out.push({f:'visa', v:'1', g:'偏好', t:'签证友好'});
    return out;
  }
  /* 简历驱动的筛选条：只在「自动筛选」还生效时显示 */
  function renderAutoBar(){
    var bar = $('#autoBar'); if(!bar) return;
    var l = jobFiltered();
    bar.hidden = !S.auto;
    if(!S.auto) return;
    $('#autoTxt').textContent = '已按简历自动筛选 · 命中 ' + l.length + ' 个岗位';
    var parts = [];
    S.region.forEach(function(v){ parts.push(FL.region[v] || v); });
    S.fn.forEach(function(v){ parts.push(FL.fn[v] || v); });
    S.level.forEach(function(v){ parts.push(FL.level[v] || v); });
    S.mode.forEach(function(v){ parts.push(FL.mode[v] || v); });
    if(S.skills.length) parts.push(S.skills.join(' / '));
    if(S.payMin || S.payMax) parts.push(payRangeText());
    $('#autoSub').innerHTML = parts.map(function(p){ return '<i>'+esc(p)+'</i>'; }).join('');
  }
  function renderFilterBar(total){
    var box = $('#fchips'); if(!box) return;
    var list = activeFilters(), MAX = 4;
    var shown = list.slice(0, MAX), rest = list.length - shown.length;
    var html = shown.map(function(a){
      return '<button type="button" class="fchip" data-frm="'+a.f+'" data-fv="'+esc(String(a.v))+'">'
           + '<b>'+a.g+'</b>'+esc(a.t)+'<i class="x">×</i></button>';
    }).join('');
    if(rest>0) html += '<button type="button" class="fmore" id="fMore">+'+rest+'</button>';
    if(!list.length){
      var n = (typeof total==='number') ? total : JOBS.length;
      html = '<span class="fempty">'+(n>0 ? '还没加条件 · 先看全部 '+n+' 个岗位' : '还没加条件')+'</span>';
    }
    box.innerHTML = html;
    var r = $('#resetAll'); if(r) r.hidden = !list.length;
    var c = $('#fCnt'); if(c){ c.hidden = !list.length; c.textContent = list.length; }
  }
  /* 工具条开关和设置项共用同一个状态，避免两个入口各说各话 */
  function syncVisaUI(){
    var b = $('#visaFriendly');
    if(b){ b.classList.toggle('on', !!S.visa); b.setAttribute('aria-pressed', S.visa ? 'true' : 'false'); }
    var s = $('#swVisaOnly');
    if(s){ s.classList.toggle('on', !!S.visa); s.setAttribute('aria-pressed', S.visa ? 'true' : 'false'); }
  }
  function setVisa(on){
    S.visa = !!on;
    S.page = 1;
    syncVisaUI();
    if(window.LXR && LXR.filterJobs) applyServerFilters();
    else renderJobs();
    if($('#fdrawer') && $('#fdrawer').classList.contains('on')) renderFilterBody();
  }
  function fOptHTML(field, val, txt, count, on, extra){
    var noCount = count === null;
    var disabled = !noCount && !count && !on;
    return '<button type="button" class="fopt'+(on?' on':'')+'" data-fs="'+field+'" data-fv="'+esc(String(val))+'"'
         + (disabled ? ' disabled' : '') + ' aria-pressed="'+(on?'true':'false')+'">'+esc(txt)
         + (noCount ? '' : '<b>'+count+(extra?'<i>+'+extra+'</i>':'')+'</b>')+'</button>';
  }
  /* 宽松开启时，缺值的岗位还会多带出多少条（同一个池子，不随选项变化） */
  function looseExtra(field){
    if(!S.loose) return 0;
    if(field!=='mode' && field!=='payMin') return 0;
    return baseList().filter(function(j){
      return matchQuery(j) && matchJob(j, field) && (field==='mode' ? j.mode==='未标注' : !j.pay);
    }).length;
  }
  function fSecHTML(title, en, inner, hint){
    return '<div class="fsec"><div class="fsec-h"><h4>'+title+'</h4><span>'+en+'</span></div><div class="fgrid">'+inner+'</div>'
         + (hint ? '<div class="fhint">'+hint+'</div>' : '') + '</div>';
  }
  /* 双把手区间滑块：右端拖到最右 = 不设上限 */
  function rangeHTML(kind, max, step, lo, hi, loLabel, hiLabel){
    var hv = hi ? hi : max;
    return '<div class="frtrack" data-frtrack="'+kind+'">'
         +  '<div class="frfill" style="left:'+(lo/max*100)+'%;right:'+(100-hv/max*100)+'%"></div>'
         +  '<input class="frin" type="range" data-rng="'+kind+'" data-part="lo" min="0" max="'+max+'" step="'+step+'" value="'+lo+'" aria-label="'+loLabel+'">'
         +  '<input class="frin" type="range" data-rng="'+kind+'" data-part="hi" min="0" max="'+max+'" step="'+step+'" value="'+hv+'" aria-label="'+hiLabel+'">'
         +  '</div>';
  }
  function syncRange(kind, wrap){
    var box = wrap || $('[data-frtrack="'+kind+'"]'); if(!box) return;
    var a = box.querySelector('[data-part="lo"]'), b = box.querySelector('[data-part="hi"]');
    if(!a || !b) return;
    var max = Number(a.max), step = Number(a.step) || 1;
    var lo = Math.round(Number(a.value)/step)*step, hi = Math.round(Number(b.value)/step)*step;
    if(hi > max) hi = max;
    if(hi < max && hi - lo < step){
      if(document.activeElement === a){ hi = Math.min(max, lo + step); b.value = hi; }
      else { lo = Math.max(0, hi - step); a.value = lo; }
    }
    if(kind === 'pay'){ S.payMin = lo; S.payMax = (hi >= max) ? 0 : hi; }
    else { S.postMin = lo; S.postMax = (hi >= max) ? 0 : hi; }
    var f = box.querySelector('.frfill');
    if(f){ f.style.left = (lo/max*100)+'%'; f.style.right = (100-hi/max*100)+'%'; }
    var out = document.getElementById(kind === 'pay' ? 'payOut' : 'postOut');
    if(out) out.textContent = kind === 'pay' ? payRangeText() : postRangeText();
    var c = $('#fCount'); if(c) c.textContent = (window.LXR && LXR.serverActive && LXR.total) ? LXR.total : jobFiltered().length;
    renderJobs();
  }
  function renderFilterBody(){
    var body = $('#fBody'); if(!body) return;
    var html = '';
    html += '<div class="floose">'
         +  '<div class="tx"><b>缺字段的岗位也展示</b><span>工作方式 / 薪资没写的岗位先留着，排到列表底部并标「待确认」</span></div>'
         +  '<button type="button" class="flsw'+(S.loose?' on':'')+'" data-loose aria-pressed="'+(S.loose?'true':'false')+'" aria-label="缺字段的岗位也展示"><i></i></button>'
         + '</div>';
    html += fSecHTML('地区','LOCATION', Object.keys(FL.region).map(function(v){
      return fOptHTML('region', v, FL.region[v], countFor('region', v), S.region.indexOf(v)>-1);
    }).join(''));
    html += fSecHTML('岗位方向','FUNCTION', Object.keys(FL.fn).map(function(v){
      return fOptHTML('fn', v, FL.fn[v], countFor('fn', v), S.fn.indexOf(v)>-1);
    }).join(''));
    if(Object.keys(FL.skills).length){
      html += fSecHTML('技能','SKILLS', Object.keys(FL.skills).map(function(v){
        return fOptHTML('skills', v, FL.skills[v], countFor('skills', v), S.skills.indexOf(v)>-1);
      }).join(''), '按岗位要求里的技术栈命中，可多选');
    }
    html += fSecHTML('届别 · 级别','LEVEL', Object.keys(FL.level).map(function(v){
      return fOptHTML('level', v, FL.level[v], countFor('level', v), S.level.indexOf(v)>-1);
    }).join(''));
    html += fSecHTML('工作方式','WORK MODEL', Object.keys(FL.mode).map(function(v){
      var ex = (v==='未标注' || !S.loose) ? 0 : looseExtra('mode');
      return fOptHTML('mode', v, FL.mode[v], countFor('mode', v), S.mode.indexOf(v)>-1, ex);
    }).join(''), '部分岗位未标注；选 Remote / Hybrid 会标「待确认」');
    html += '<div class="fsec">'
         +  '<div class="frhead"><h4>年薪区间</h4><span>SALARY</span><b id="payOut">'+payRangeText()+'</b></div>'
         +  rangeHTML('pay', PAY_MAX, PAY_STEP, S.payMin, S.payMax, '年薪下限', '年薪上限')
         +  '<div class="frscale"><span>$0</span><span>$200K</span><span>不限上限</span></div>'
         +  '<div class="fhint">两端可拖 · 最右＝不限上限；未公开薪资标「待确认」</div>'
         +  '</div>';
    html += '<div class="fsec">'
         +  '<div class="frhead"><h4>发布时间</h4><span>POSTED</span><b id="postOut">'+postRangeText()+'</b></div>'
         +  rangeHTML('post', POST_MAX, 1, S.postMin, S.postMax, '最早发布时间', '最近发布时间')
         +  '<div class="frscale"><span>今天</span><span>15 天前</span><span>不限</span></div>'
         +  '</div>';
    body.innerHTML = html;
    var c = $('#fCount'); if(c) c.textContent = (window.LXR && LXR.serverActive && LXR.total) ? LXR.total : jobFiltered().length;
  }
  function toggleFilter(field, raw){
    S.auto = false;
    if(field==='loose'){
      S.loose = !S.loose;
    } else if(field==='payRange'){
      S.payMin = 0; S.payMax = 0;
    } else if(field==='postRange'){
      S.postMin = 0; S.postMax = 0;
    } else if(field==='visa'){
      S.visa = false; syncVisaUI();
    } else if(S[field]){
      var arr = S[field], i = arr.indexOf(raw);
      if(i>-1) arr.splice(i,1); else arr.push(raw);
    }
    if(field==='region' || field==='fn' || field==='visa') applyServerFilters();
    else renderJobs();
    if($('#fdrawer').classList.contains('on')) renderFilterBody();
  }
  function syncFilterMode(){
    var d = $('#fdrawer'); if(!d) return;
    var p = d.querySelector('.fpanel');
    d.setAttribute('aria-hidden', d.classList.contains('on') ? 'false' : 'true');
    if(p){ p.setAttribute('role','dialog'); p.setAttribute('aria-modal','true'); }
  }
  function openFilters(){
    renderFilterBody();
    var d = $('#fdrawer'); if(!d) return;
    var b = $('#fBody'); if(b) b.scrollTop = 0;
    d.classList.add('on');
    d.setAttribute('aria-hidden','false');
    document.body.style.overflow = 'hidden';
  }
  function closeFilters(){
    var d = $('#fdrawer'); if(!d) return;
    d.classList.remove('on');
    d.setAttribute('aria-hidden','true');
    document.body.style.overflow = '';
  }
  function clearFilters(keepQuery){
    S.region = []; S.fn = []; S.level = []; S.mode = []; S.skills = [];
    S.payMin = 0; S.payMax = 0; S.postMin = 0; S.postMax = 0; S.auto = false;
    S.visa = false; syncVisaUI();
    if(!keepQuery){ S.q=''; var qi=$('#q'); if(qi) qi.value=''; }
    S.page = 1;
    applyServerFilters();
    if($('#fdrawer').classList.contains('on')) renderFilterBody();
  }

  /* 列表卡不再有匹配分：分数只来自服务端 /api/ai/match（AI 选岗视图）。
     旧版本这里用本地公式编一个分数，已经删除，页面不允许再出现。 */

  function jobHTML(j){
    var k = key(j), sv = isSaved(k), od = isOpt(k), off = offJobs.has(k);
    var qa = null;
    for(var qi=0; qi<QUE.ats.length; qi++){ if(QUE.ats[qi].k===k){ qa=QUE.ats[qi]; break; } }
    var st = od ? 'done' : (qa ? (qa.s==='wait' ? 'wait' : (qa.s==='run' ? 'run' : '')) : '');
    var atsLbl = st==='done' ? '已优化' : st==='wait' ? '待优化' : st==='run' ? '优化中' : 'ATS 优化';
    var qm = null;
    for(var qj=0; qj<QUE.mock.length; qj++){ if(QUE.mock[qj].k===k){ qm=QUE.mock[qj]; break; } }
    var mst = qm ? (qm.s==='wait' ? 'wait' : 'done') : '';
    var mockLbl = mst==='done' ? '已模拟' : mst==='wait' ? '待模拟' : 'AI Mock';

    /* 来源：「ATS · 官网直采」只留平台名 */
    var plat = String(j.ind || '').replace(/\s*·\s*官网直采\s*$/, '');

    /* 元信息：只放已经确认的字段，待确认的一律不显示；当前筛选命中的维度排前面 */
    var facts = [];
    var cityTxt = j.city || '';
    if(j.city === '多地' && j.region && REGION_LABEL[j.region]) cityTxt = REGION_LABEL[j.region] + ' · 多地';
    if(cityTxt)                         facts.push({ ic:IC.pin,   t:cityTxt });
    if(j.level && j.level !== '未标注') facts.push({ ic:IC.cap,   t:j.level });
    if(j.exp   && j.exp   !== '未标注') facts.push({ ic:IC.clock, t:j.exp });
    if(j.fn    && MFN[j.fn])            facts.push({ ic:IC.grid,  t:MFN[j.fn] });
    if(j.mode  && j.mode  !== '未标注') facts.push({ ic:IC.brief, t:j.mode });
    if(j.pay)                           facts.push({ ic:IC.pay,   t:j.payText, cls:'pay' });
    var factsHTML = facts.length
      ? '<div class="jfacts">' + facts.map(function(c){
          return '<div class="jf ' + (c.cls || '') + '">' + c.ic + '<b>' + esc(c.t) + '</b></div>';
        }).join('') + '</div>'
      : '';

    /* 技能标签：真实抓取到的技能，最多 4 个 + 折叠计数 */
    var skAll = (j.skills || []).filter(Boolean);
    var skShow = skAll.slice(0, 4), skRest = skAll.length - skShow.length;
    var skillsHTML = skAll.length
      ? '<div class="jsk">' + skShow.map(function(x){ return '<span>' + esc(x) + '</span>'; }).join('')
          + (skRest > 0 ? '<span class="more">+' + skRest + '</span>' : '') + '</div>'
      : '';

    /* 公司行：公司 / 平台 · 国家 */
    var regTxt = (j.region && REGION_LABEL[j.region]) ? REGION_LABEL[j.region] : '';
    var compLine = esc(j.c) + (plat ? '<span class="jsl">/</span>' + esc(plat) : '') + (regTxt ? '<span class="jdot">·</span>' + esc(regTxt) : '');

    var side = '';

    /* 详情入口：优先用卡片自带的真实 id（bridge.mapJob 已映射 card_v2.id），
       没有时回落到 LXR.idByKey（company|title → id），再没有就不带 data-open */
    var jid = jobIdOf(j);
    var openAttr = jid ? ' data-open="' + esc(jid) + '" tabindex="0" role="group" aria-label="查看岗位详情：' + esc(j.title) + '"' : '';

    return '<div class="job' + (off ? ' off' : '') + '"' + openAttr + '>'
      +   '<div class="tile">' + esc(j.i) + '</div>'
      +   '<div class="jmain">'
      +     '<div class="jt">' + esc(j.title) + (off ? '<span class="jofftag">已下线</span>' : '') + '</div>'
      +     '<div class="jc">' + compLine + '</div>'
      +     factsHTML
      +     skillsHTML
      +     '<div class="jfoot">'
      +       '<div class="jtagline">'
      +         (j.fresh ? '<span class="jnew">今日新上线</span>' : '')
      +         '<span class="ago">' + ago(j.ago) + '</span>'
      +       '</div>'
      +       '<div class="acts">'
      +         '<button class="ico ' + (sv ? 'on' : '') + '" data-save="' + esc(k) + '" aria-label="收藏">' + IC.heart + '</button>'
      +         '<button class="act ats ' + st + '" data-ats="' + esc(k) + '"' + ((off && st !== 'done') ? ' disabled' : '') + '><i class="ichip">' + IC.spark + '</i>' + atsLbl + '</button>'
      +         '<button class="act mock ' + mst + '" data-mock="' + esc(k) + '"' + ((off && mst !== 'done') ? ' disabled' : '') + '><i class="ichip">' + IC.chat + '</i>' + mockLbl + '</button>'
      +       '</div>'
      +     '</div>'
      +   '</div>'
      +   side
      +   (off ? '<div class="offcut"><i></i><b>该岗位已下线 · 不能再投递</b><i></i></div>' : '')
      + '</div>';
  }
  /* ==================================================== 岗位详情抽屉 */
  var JD_SECTION_LABELS = {
    requirements:'任职要求', responsibilities:'工作职责', qualifications:'任职资格',
    benefits:'福利待遇', skills:'技能要求', about:'团队介绍', description:'岗位描述'
  };
  var JD_RECOMMEND_LABELS = {
    apply_now:'现在就能投', improve_then_apply:'先补一项再投', low_priority:'暂不建议投'
  };

  function jobIdOf(j){
    if(j && j.id) return String(j.id);
    if(window.LXR && LXR.idByKey) return String(LXR.idByKey.get(key(j)) || '');
    return '';
  }
  function jobByKeyOrId(id){
    for(var i=0;i<JOBS.length;i++){
      if(String(JOBS[i].id)===String(id)) return JOBS[i];
    }
    return null;
  }
  function jdExternalUrl(url){
    var s = String(url || '').trim();
    return /^https?:\/\//i.test(s) ? s : '';
  }
  function jdInitial(name){
    var s = String(name || '').trim();
    return s ? s.charAt(0).toUpperCase() : '?';
  }
  function jdWords(value){
    var s = String(value || '').trim();
    if(!s) return '';
    return s.replace(/(^|\s)\S/g, function(t){ return t.toUpperCase(); });
  }
  function jdParagraphs(text){
    var blocks = String(text || '').replace(/\r\n/g, '\n').split(/\n{2,}/);
    var out = [];
    blocks.forEach(function(block){
      var s = block.trim();
      if(!s) return;
      out.push('<p>' + esc(s).replace(/\n/g, '<br>') + '</p>');
    });
    return out.join('');
  }
  /* ---------- 相似岗位：卡片字段与列表卡同源（card_v2），只做精简渲染 ---------- */
  var JD_SIMILAR_REASON = { like_direction:'同方向', like_region:'同地区', same_company:'同公司' };
  function jdSalaryText(salary){
    if(!salary || typeof salary.min !== 'number' || !Number.isFinite(salary.min)) return '';
    var currency = String(salary.currency || '').toUpperCase();
    var interval = salary.interval === 'hour' ? 'hour' : salary.interval === 'month' ? 'month' : 'year';
    var part = function(value){
      return interval === 'year' ? Math.round(value / 1000) + 'K' : fmtN(Math.round(value));
    };
    var max = typeof salary.max === 'number' && Number.isFinite(salary.max) ? part(salary.max) : '';
    var unit = interval === 'year' ? ' / yr' : interval === 'month' ? ' / mo' : ' / hr';
    return (currency ? currency + ' ' : '') + part(salary.min) + (max ? '–' + max : '') + unit;
  }
  function jdSimilarCardHTML(job){
    var id = job && job.id != null ? String(job.id) : '';
    var title = job && job.title ? String(job.title).trim() : '';
    if(!/^\d+$/.test(id) || !title) return '';
    var company = job.company && job.company.name ? String(job.company.name).trim() : '';
    var location = job.location && job.location.label ? String(job.location.label).trim() : '';
    var salary = jdSalaryText(job.salary);
    var reason = JD_SIMILAR_REASON[job.reason] || '';
    var skills = Array.isArray(job.skills)
      ? job.skills.filter(function(s){ return s && s.name; }).slice(0, 2)
      : [];
    var hasSub = Boolean(company || location);
    return '<button class="jdsim" type="button" data-jdsim="' + esc(id) + '" aria-label="切换到这个相似岗位：' + esc(title) + '">'
      +   '<span class="jdsimMain">'
      +     '<span class="jdsimTitle">' + esc(title) + '</span>'
      +     (hasSub ? '<span class="jdsimSub">' + (company ? esc(company) : '') + (company && location ? '<i>·</i>' : '') + (location ? esc(location) : '') + '</span>' : '')
      +   '</span>'
      +   '<span class="jdsimChips">'
      +     (reason ? '<span class="jdsimWhy">' + esc(reason) + '</span>' : '')
      +     (salary ? '<span class="jdsimPay">' + esc(salary) + '</span>' : '')
      +     skills.map(function(s){ return '<span class="jdsimSk">' + esc(s.name) + '</span>'; }).join('')
      +   '</span>'
      + '</button>';
  }
  function jobSimilarHTML(){
    /* 整块先隐藏：无结果或接口失败时保持隐藏，不出现空占位 */
    return '<section class="jdsec jdsimilar" id="jdSimilar" hidden>'
      + '<h3>相似岗位</h3><div class="jdsimlist" id="jdSimilarList"></div></section>';
  }
  function loadJobSimilar(id, seq){
    var box = $('#jdSimilar'); if(!box) return;
    if(!window.LXR || typeof LXR.api !== 'function') return;
    var signal = (jobCtx && jobCtx.seq === seq && jobCtx.abort) ? jobCtx.abort.signal : undefined;
    LXR.api('/api/jobs/' + encodeURIComponent(id) + '/similar?limit=' + JD_SIMILAR_LIMIT,
      signal ? { signal: signal } : {}).then(function(response){
      return response.json();
    }).then(function(data){
      if(!jobCtx || jobCtx.seq !== seq) return;
      var boxNow = $('#jdSimilar'); if(!boxNow) return;
      var list = $('#jdSimilarList');
      var jobs = data && Array.isArray(data.jobs) ? data.jobs : [];
      var html = jobs.map(jdSimilarCardHTML).filter(Boolean).join('');
      if(!list || !html){ boxNow.hidden = true; if(list) list.innerHTML = ''; return; }
      list.innerHTML = html;
      boxNow.hidden = false;
    }).catch(function(error){
      if(error && error.name === 'AbortError') return;
      /* 相似岗位是附加信息：失败时静默隐藏，不影响详情主体 */
      var boxNow = $('#jdSimilar');
      if(boxNow){
        boxNow.hidden = true;
        var list = $('#jdSimilarList'); if(list) list.innerHTML = '';
      }
    });
  }
  /* ---------- 异步链接复检：只提示，不关闭抽屉、不隐藏投递 ---------- */
  function showJobLinkWarning(){
    var body = $('#jobDlgBody'); if(!body || $('#jdLinkWarn')) return;
    var warn = document.createElement('div');
    warn.className = 'jdwarn';
    warn.id = 'jdLinkWarn';
    warn.setAttribute('role', 'status');
    warn.innerHTML = '<b>链接可能失效</b><span>官网链接这次没打开；投递入口保留，去官网确认岗位是否还在。</span>';
    body.insertBefore(warn, body.firstChild);
  }
  function scheduleJobVerify(id, ctx){
    if(jdVerifiedIds[id]) return;
    if(!window.LXR || typeof LXR.api !== 'function') return;
    clearTimeout(ctx.verifyTimer);
    ctx.verifyTimer = setTimeout(function(){
      if(jdVerifiedIds[id]) return;
      if(!jobCtx || jobCtx !== ctx || jobCtx.id !== id) return;
      jdVerifiedIds[id] = true;
      /* dryRun：浏览详情不是维护任务，绝不能让一次打开把岗位写进下架流程 */
      LXR.api('/api/jobs/' + encodeURIComponent(id) + '/verify?dryRun=1', {
        method: 'POST',
        signal: ctx.abort ? ctx.abort.signal : undefined
      }).then(function(response){
        return response.json();
      }).then(function(data){
        if(!jobCtx || jobCtx !== ctx || jobCtx.id !== id) return;
        var verify = (data && data.verify) || {};
        if(verify.closed || verify.wouldClose || verify.jobClosed || verify.availability === 'closed'){
          showJobLinkWarning();
        }
      }).catch(function(error){
        if(!error || error.name === 'AbortError') return;
        if(!jobCtx || jobCtx !== ctx || jobCtx.id !== id) return;
        /* 410 = 服务端已判定失效；502 = 判定关闭但还没下架（dryRun 之外的兜底） */
        if(error.status === 410 || error.status === 502) showJobLinkWarning();
      });
    }, JD_VERIFY_DELAY);
  }
  function jdBenchmark(b){
    if(!b || typeof b.p50 !== 'number') return '';
    var currency = String(b.currency || '').toUpperCase();
    var amount = (currency === 'USD' ? '$' : currency ? currency + ' ' : '$') + fmtN(Math.round(b.p50));
    var sample = b.sampleSize ? '（样本 ' + fmtN(b.sampleSize) + '）' : '';
    return '同职能参考 ' + amount + sample + ' · 仅供参考';
  }
  function jdDeadline(detail){
    var raw = detail.valid_through;
    if(!raw) return { text:'未标注截止', note:'官网没有给出可核实的截止日期', cls:'' };
    var ts = Date.parse(raw);
    if(!Number.isFinite(ts)) return { text:'未标注截止', note:'', cls:'' };
    var date = new Date(ts);
    var label = (date.getMonth()+1) + ' 月 ' + date.getDate() + ' 日截止';
    var days = Math.ceil((ts - Date.now()) / 86400000);
    if(days < 0) return { text:'已过截止日期', note:'', cls:'bad' };
    if(days <= 7) return { text:label, note:'仅剩 ' + Math.max(days, 0) + ' 天', cls:'bad' };
    return { text:label, note:'', cls:'' };
  }
  function jdExperience(detail, card){
    if(detail.experience_text) return detail.experience_text;
    var lo = detail.experience_min_years, hi = detail.experience_max_years;
    if(lo != null && hi != null) return lo + '–' + hi + ' 年';
    if(lo != null) return lo + '+ 年';
    if(hi != null) return '≤' + hi + ' 年';
    if(card && card.exp && card.exp !== '未标注') return card.exp;
    return '未标注经验';
  }
  function jdSponsorship(detail){
    var raw = String(detail.sponsorship || '').toLowerCase();
    var fields = detail.field_evidence && detail.field_evidence.fields;
    var entry = fields && fields.sponsorship;
    var inferred = !!entry && (entry.status === 'pending_recheck' || entry.source === 'official_description_inferred');
    if(raw === 'no') return { text:'明示不提供 Sponsor', note:'岗位明确写了不支持签证赞助', cls:'' };
    if(raw === 'yes'){
      return inferred
        ? { text:'历史线索：可能 Sponsor', note:'岗位描述里是推断线索，投递前请向公司确认', cls:'' }
        : { text:'明示支持 Sponsor', note:'岗位描述里写明提供签证赞助', cls:'good' };
    }
    return { text:'未标注 Sponsor', note:'官网没有说明是否提供赞助', cls:'' };
  }
  function jdPosted(detail){
    if(!detail.posted_at) return '未标注';
    var ts = Date.parse(detail.posted_at);
    if(!Number.isFinite(ts)) return '未标注';
    var mins = Math.max(1, Math.round((Date.now() - ts) / 60000));
    /* 超过一年就不再用「周」计数：144 周前没人看得懂，2 年前才像人话 */
    if(mins >= 525600) return Math.max(1, Math.floor(mins / 525600)) + ' 年前';
    return ago(mins);
  }
  function jdFactHTML(label, value, note, cls){
    return '<div class="jdfact' + (cls ? ' ' + cls : '') + '">'
      + '<span class="k">' + esc(label) + '</span>'
      + '<b>' + esc(value) + '</b>'
      + (note ? '<span class="n">' + esc(note) + '</span>' : '')
      + '</div>';
  }
  function jobHeadHTML(detail, card){
    var title = (detail && detail.title) || (card && card.title) || '岗位详情';
    var company = (detail && detail.company) || (card && card.c) || '';
    var region = (detail && detail.region) || (card && card.city) || '';
    var bits = [];
    if(company) bits.push(esc(company));
    if(region) bits.push(esc(region));
    if(detail){
      var workplace = jdWords(detail.workplace_type);
      if(workplace) bits.push(esc(workplace));
      if(detail.employment_type) bits.push(esc(detail.employment_type));
    } else if(card){
      if(card.level && card.level !== '未标注') bits.push(esc(card.level));
      if(card.mode && card.mode !== '未标注') bits.push(esc(card.mode));
    }
    var logo = detail ? jdExternalUrl(detail.logo_url || detail.logo_fallback_url) : '';
    return '<header class="jdhead">'
      +   '<div class="jdtile"><span>' + esc(jdInitial(company || title)) + '</span>'
      +     (logo ? '<img src="' + esc(logo) + '" alt="" loading="lazy" referrerpolicy="no-referrer" style="visibility:hidden">' : '')
      +   '</div>'
      +   '<div class="jdheadmain">'
      +     '<h2 class="jdtitle" id="jobDlgTitle">' + esc(title) + '</h2>'
      +     '<div class="jdsub">' + bits.join('<i>·</i>') + '</div>'
      +   '</div>'
      +   '<button class="x jdclose" type="button" data-jdclose aria-label="关闭岗位详情">'
      +     '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>'
      +   '</button>'
      + '</header>';
  }
  function jobSkeletonHTML(card){
    var line = function(w){ return '<i class="jdsk-line" style="width:' + w + '%"></i>'; };
    return jobHeadHTML(null, card)
      + '<div class="jdscroll jdsk" aria-hidden="true">'
      +   '<div class="jdsk-facts"><i></i><i></i><i></i><i></i></div>'
      +   '<div class="jdsk-acts"><i></i><i></i><i></i></div>'
      +   '<div class="jdsk-body">' + line(92) + line(84) + line(96) + line(72) + line(88) + line(46) + '</div>'
      +   '<div class="jdsk-body">' + line(86) + line(94) + line(64) + '</div>'
      + '</div>';
  }
  function jobFactsHTML(detail, card){
    var salary = detail.salary_range;
    var benchmark = salary ? '' : jdBenchmark(detail.salary_benchmark);
    var salaryNote = salary ? '' : (benchmark || '官网未公开薪资');
    var deadline = jdDeadline(detail);
    var sponsor = jdSponsorship(detail);
    var facts = [
      jdFactHTML('薪资', salary || '未公开', salaryNote, salary ? 'pay' : ''),
      jdFactHTML('经验', jdExperience(detail, card), ''),
      jdFactHTML('截止', deadline.text, deadline.note, deadline.cls),
      jdFactHTML('赞助', sponsor.text, sponsor.note, sponsor.cls),
      jdFactHTML('发布', jdPosted(detail), '')
    ];
    return '<div class="jdfacts jdfacts-detail">' + facts.join('') + '</div>';
  }
  function jobActionsHTML(detail, k){
    var sv = k ? isSaved(k) : false;
    return '<div class="jdactbar">'
      +   '<button class="jdbtn primary" type="button" data-jdapply>投递官网'
      +     '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7M9 7h8v8"/></svg>'
      +   '</button>'
      +   '<button class="jdbtn' + (sv ? ' on' : '') + '" type="button" data-jdsave aria-pressed="' + (sv ? 'true' : 'false') + '">'
      +     '<span>' + (sv ? '已收藏' : '收藏') + '</span>'
      +   '</button>'
      +   '<button class="jdbtn" type="button" data-jdats>' + IC.spark + 'ATS 优化</button>'
      +   '<button class="jdbtn" type="button" data-jdmock>' + IC.chat + 'AI Mock</button>'
      + '</div>'
      + '<div class="jdmatch" id="jdMatch" aria-live="polite"></div>';
  }
  function jdSection(title, html){
    if(!html) return '';
    return '<section class="jdsec"><h3>' + esc(title) + '</h3>' + html + '</section>';
  }
  function jobSectionsHTML(detail){
    var out = [];
    if(detail.description) out.push(jdSection('岗位描述', jdParagraphs(detail.description)));
    var structured = detail.requirements_structured;
    var hasStructured = false;
    if(structured && structured.sections && typeof structured.sections === 'object'){
      Object.keys(structured.sections).forEach(function(name){
        var items = structured.sections[name];
        if(!Array.isArray(items) || !items.length) return;
        hasStructured = true;
        var label = JD_SECTION_LABELS[name] || name;
        out.push(jdSection(label, '<ul class="jdlist">' + items.map(function(item){
          return '<li>' + esc(item) + '</li>';
        }).join('') + '</ul>'));
      });
    }
    if(!hasStructured){
      if(detail.requirements) out.push(jdSection('任职要求', jdParagraphs(detail.requirements)));
      if(detail.responsibilities) out.push(jdSection('工作职责', jdParagraphs(detail.responsibilities)));
      if(detail.nice_to_have) out.push(jdSection('加分项', jdParagraphs(detail.nice_to_have)));
    } else if(detail.nice_to_have){
      out.push(jdSection('加分项', jdParagraphs(detail.nice_to_have)));
    }
    if(out.length) return out.join('');
    return '<div class="jdempty"><p>官网未提供正文，点官网查看完整 JD。</p>'
      + '<button class="jdlink" type="button" data-jdapply>打开官网</button></div>';
  }
  function jobCompanyHTML(detail){
    var profile = detail.company_profile;
    if(!profile || typeof profile !== 'object') return '';
    var facts = [];
    if(profile.industry) facts.push(profile.industry);
    if(profile.size_band) facts.push(profile.size_band + ' 人');
    if(profile.hq_country) facts.push(profile.hq_country);
    if(!profile.description && !facts.length) return '';
    return '<section class="jdsec jdcompany"><h3>公司信息</h3>'
      + (profile.description ? '<p>' + esc(profile.description) + '</p>' : '')
      + (facts.length ? '<div class="jdchips">' + facts.map(function(f){ return '<span>' + esc(f) + '</span>'; }).join('') + '</div>' : '')
      + '</section>';
  }
  function jobDetailHTML(detail, card){
    var k = jobCtx ? jobCtx.k : '';
    return jobHeadHTML(detail, card)
      + '<div class="jdscroll">'
      +   jobFactsHTML(detail, card)
      +   jobActionsHTML(detail, k)
      +   jobSectionsHTML(detail)
      +   jobCompanyHTML(detail)
      +   jobSimilarHTML()
      + '</div>';
  }
  function jobErrorHTML(error, card){
    var status = error && error.status;
    var closed = status === 410;
    var missing = status === 404;
    var title = closed ? '该岗位已下架' : missing ? '岗位不存在或已下线' : '岗位暂时打不开';
    var note = closed
      ? '官网链接已经失效，这个岗位不能再投递。列表和收藏不受影响。'
      : missing
        ? '这条岗位可能已经从源站撤下，换一个岗位看看。'
        : '网络或服务端出了点问题，列表和筛选都还在，可以重试。';
    var cardTitle = (card && card.title) || '';
    return jobHeadHTML(cardTitle ? { title: cardTitle, company: card && card.c, region: card && card.city } : null, card)
      + '<div class="jdscroll">'
      +   '<div class="jderr" role="alert">'
      +     '<div class="jderric">' + (closed ? '!' : '?') + '</div>'
      +     '<h3>' + esc(title) + '</h3>'
      +     '<p>' + esc(note) + '</p>'
      +     '<div class="jderrbtns">'
      +       ((!closed && !missing) ? '<button class="jdbtn primary" type="button" data-jdretry>重试</button>' : '')
      +       ((!closed) ? '<button class="jdbtn" type="button" data-jdapply>去官网</button>' : '')
      +     '</div>'
      +   '</div>'
      + '</div>';
  }
  function jdMatchGuideHTML(){
    return '<div class="jdmatch-line"><b>还没有匹配分</b>'
      + '<span>上传并确认求职画像后，这里会显示服务端给出的匹配度。</span>'
      + '<button class="jdlink" type="button" data-jdresume>去简历页</button></div>';
  }
  function jdMatchEmptyHTML(){
    return '<div class="jdmatch-line"><b>暂无匹配分</b>'
      + '<span>服务端还没有这个小岗位的评分记录；不会用本地公式代替。</span></div>';
  }
  function jdMatchScoreHTML(match, profileVersion){
    var score = Number(match && match.match_score);
    if(!Number.isFinite(score)) return jdMatchEmptyHTML();
    var label = JD_RECOMMEND_LABELS[match.recommendation_type] || '';
    var version = match.resume_profile_version || profileVersion;
    return '<div class="jdmscore"><b>' + Math.round(score) + '</b><span>服务端匹配分</span>'
      + (label ? '<i>' + esc(label) + '</i>' : '') + '</div>'
      + (match.match_reason ? '<p class="jdmreason">' + esc(match.match_reason) + '</p>' : '')
      + '<span class="jdmsrc">基于简历 v' + esc(String(version || '?')) + ' · 同简历版本内可比</span>';
  }
  function confirmedResumeId(){
    var items = (window.LXR && LXR.resumeItems) || [];
    for(var i=0;i<items.length;i++){
      if(items[i] && items[i].realId && items[i].confirmed) return items[i].realId;
    }
    return null;
  }
  function loadJobMatch(detail, seq){
    var box = $('#jdMatch'); if(!box) return;
    var resumeId = confirmedResumeId();
    if(!resumeId){ box.innerHTML = jdMatchGuideHTML(); return; }
    if(!window.LXR || typeof LXR.api !== 'function'){ box.innerHTML = jdMatchEmptyHTML(); return; }
    box.innerHTML = '<div class="jdmatch-line dim"><i class="jdspinner"></i>正在读取匹配分…</div>';
    var url = '/api/ai/match?jobId=' + encodeURIComponent(detail.id) + '&resumeId=' + encodeURIComponent(resumeId);
    var signal = jobCtx && jobCtx.abort ? jobCtx.abort.signal : undefined;
    LXR.api(url, signal ? { signal: signal } : {}).then(function(response){
      return response.json();
    }).then(function(data){
      if(!jobCtx || jobCtx.seq !== seq) return;
      var boxNow = $('#jdMatch'); if(!boxNow) return;
      boxNow.innerHTML = data && data.match
        ? jdMatchScoreHTML(data.match, data.resume_profile_version)
        : jdMatchEmptyHTML();
    }).catch(function(error){
      if(!jobCtx || jobCtx.seq !== seq) return;
      if(error && error.name === 'AbortError') return;
      var boxNow = $('#jdMatch');
      if(boxNow) boxNow.innerHTML = '<div class="jdmatch-line dim">匹配分暂时读不到</div>';
    });
  }
  function focusJobDialog(){
    var close = $('#jobDlg [data-jdclose]');
    if(close){ try{ close.focus({preventScroll:true}); return; }catch(e){} }
    var dlg = $('#jobDlg'); if(dlg) dlg.focus();
  }
  function jdFocusables(){
    var dlg = $('#jobDlg'); if(!dlg) return [];
    return Array.prototype.slice.call(dlg.querySelectorAll('button:not([disabled]),a[href],input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])'))
      .filter(function(el){ return el.offsetParent !== null; });
  }
  function openJob(id, trigger){
    id = String(id || '');
    if(!id){ toast('这条岗位缺少详情 ID，暂时打不开'); return; }
    if(jobCtx && jobCtx.id === id) return;
    if(jobCtx) closeJob(true);
    var card = jobByKeyOrId(id);
    var mask = $('#jobMask'), dlg = $('#jobDlg'), body = $('#jobDlgBody');
    if(!mask || !dlg || !body) return;
    var ctx = {
      id: id,
      k: card ? key(card) : '',
      trigger: trigger || document.activeElement,
      seq: ++jobSeq,
      abort: (typeof AbortController === 'function') ? new AbortController() : null,
      loading: true,
      skeletonTimer: 0,
      verifyTimer: 0
    };
    jobCtx = ctx;
    mask.classList.add('on');
    mask.setAttribute('aria-hidden', 'false');
    dlg.setAttribute('aria-busy', 'true');
    document.body.style.overflow = 'hidden';
    body.innerHTML = jobHeadHTML(null, card);
    focusJobDialog();
    ctx.skeletonTimer = setTimeout(function(){
      if(!jobCtx || jobCtx.seq !== ctx.seq || !ctx.loading) return;
      body.innerHTML = jobSkeletonHTML(card);
      dlg.setAttribute('aria-busy', 'true');
    }, JOB_SKELETON_DELAY);
    if(!window.LXR || typeof LXR.jobDetail !== 'function'){
      clearTimeout(ctx.skeletonTimer);
      ctx.loading = false;
      body.innerHTML = jobErrorHTML({ status: 500 }, card);
      return;
    }
    LXR.jobDetail(id, ctx.abort ? { signal: ctx.abort.signal } : {}).then(function(detail){
      if(!jobCtx || jobCtx.seq !== ctx.seq) return;
      clearTimeout(ctx.skeletonTimer);
      ctx.loading = false;
      if(!ctx.k) ctx.k = (detail.company || '') + '|' + (detail.title || '');
      body.innerHTML = jobDetailHTML(detail, card);
      dlg.setAttribute('aria-busy', 'false');
      wireJobLogo();
      loadJobMatch(detail, ctx.seq);
      loadJobSimilar(detail.id, ctx.seq);
      scheduleJobVerify(detail.id, ctx);
    }).catch(function(error){
      if(!jobCtx || jobCtx.seq !== ctx.seq) return;
      if(error && error.name === 'AbortError') return;
      clearTimeout(ctx.skeletonTimer);
      ctx.loading = false;
      body.innerHTML = jobErrorHTML(error, card);
      dlg.setAttribute('aria-busy', 'false');
      focusJobDialog();
    });
  }
  function closeJob(silent){
    var ctx = jobCtx;
    if(!ctx) return;
    jobCtx = null;
    clearTimeout(ctx.skeletonTimer);
    clearTimeout(ctx.verifyTimer);
    if(ctx.abort){ try{ ctx.abort.abort(); }catch(e){} }
    var mask = $('#jobMask'), dlg = $('#jobDlg');
    if(mask){ mask.classList.remove('on'); mask.setAttribute('aria-hidden', 'true'); }
    if(dlg) dlg.setAttribute('aria-busy', 'false');
    document.body.style.overflow = '';
    if(!silent && ctx.trigger && document.documentElement.contains(ctx.trigger)){
      try{ ctx.trigger.focus({ preventScroll:true }); }catch(e){ try{ ctx.trigger.focus(); }catch(e2){} }
    }
  }
  function wireJobLogo(){
    var img = $('#jobDlg .jdtile img');
    if(!img) return;
    var show = function(){ img.style.visibility = ''; };
    var drop = function(){ if(img.parentNode) img.parentNode.removeChild(img); };
    if(img.complete){
      if(img.naturalWidth) show(); else drop();
      return;
    }
    img.addEventListener('load', show);
    img.addEventListener('error', drop);
  }
  function reloadJobDetail(){
    if(!jobCtx) return;
    var id = jobCtx.id, trigger = jobCtx.trigger;
    closeJob(true);
    openJob(id, trigger);
  }

  function renderPager(total, page){
    var pg = $('#pager'); if(!pg) return;
    if(total<=1){ pg.hidden = true; pg.innerHTML=''; return; }
    pg.hidden = false;
    var chevL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m14 6-6 6 6 6"/></svg>';
    var chevR = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m10 6 6 6-6 6"/></svg>';
    var html = '<button class="pg" data-pg="prev"'+(page===1?' disabled':'')+' aria-label="上一页">'+chevL+'</button>';
    var shown = [];
    for(var n=1; n<=total; n++){
      if(total<=7 || n===1 || n===total || Math.abs(n-page)<=1) shown.push(n);
      else if(shown[shown.length-1] !== 0) shown.push(0);
    }
    shown.forEach(function(n){
      html += n===0 ? '<span class="pgd">…</span>'
                    : '<button class="pg '+(n===page?'on':'')+'" data-pg="'+n+'">'+n+'</button>';
    });
    html += '<button class="pg" data-pg="next"'+(page===total?' disabled':'')+' aria-label="下一页">'+chevR+'</button>';
    pg.innerHTML = html;
  }

  function fmtN(n){ return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function fmtTs(ts){
    var d = new Date(ts), z = function(n){ return n<10 ? '0'+n : ''+n; };
    return (d.getMonth()+1)+'-'+z(d.getDate())+' '+z(d.getHours())+':'+z(d.getMinutes());
  }

  var PPL = 10, pLogPage = 1;

  function renderPlgPager(total, page){
    var pg = $('#ptsPager'); if(!pg) return;
    if(total<=1){ pg.innerHTML=''; return; }
    var chevL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m14 6-6 6 6 6"/></svg>';
    var chevR = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m10 6 6 6-6 6"/></svg>';
    var html = '<button class="pg" data-ppg="prev"'+(page===1?' disabled':'')+' aria-label="上一页">'+chevL+'</button>';
    var shown = [];
    for(var n=1; n<=total; n++){
      if(total<=7 || n===1 || n===total || Math.abs(n-page)<=1) shown.push(n);
      else if(shown[shown.length-1] !== 0) shown.push(0);
    }
    shown.forEach(function(n){
      html += n===0 ? '<span class="pgd">…</span>'
                    : '<button class="pg '+(n===page?'on':'')+'" data-ppg="'+n+'">'+n+'</button>';
    });
    html += '<button class="pg" data-ppg="next"'+(page===total?' disabled':'')+' aria-label="下一页">'+chevR+'</button>';
    pg.innerHTML = html;
  }

  function renderPoints(){
    var balEl = $('#ptsBal'); if(!balEl) return;
    balEl.textContent = fmtN(PTS);
    var list = $('#ptsLog'), empty = $('#ptsEmpty'), foot = $('#ptsFoot');
    if(!PLOG.length){
      if(list) list.innerHTML='';
      if(empty) empty.hidden=false;
      if(foot) foot.hidden = true;
      return;
    }
    if(empty) empty.hidden = true;
    var spendN = 0, spendSum = 0;
    PLOG.forEach(function(x){ if(x.cost>0){ spendN++; spendSum += x.cost; } });
    var hintEl = $('#ptsHint');
    if(hintEl){
      hintEl.innerHTML = spendN
        ? '累计使用 <b>'+spendN+'</b> 次 · 共扣 <b>'+fmtN(spendSum)+'</b> 分'
        : '还没有扣分记录';
    }
    var totalP = Math.max(1, Math.ceil(PLOG.length/PPL));
    if(pLogPage > totalP) pLogPage = totalP;
    if(pLogPage < 1) pLogPage = 1;
    var from0 = (pLogPage-1)*PPL;
    var pageRows = PLOG.slice(from0, from0+PPL);
    var cntEl = $('#ptsCount');
    if(cntEl) cntEl.innerHTML = '第 '+(from0+1)+'–'+(from0+pageRows.length)+' 条 · 共 <b>'+PLOG.length+'</b> 条';
    if(list) list.innerHTML = pageRows.map(function(x){
      var cls = x.kind==='ats' ? 'ats' : x.kind==='mock' ? 'mock' : 'gift';
      var lbl = x.label || (x.kind==='ats' ? 'ATS 优化' : x.kind==='mock' ? 'AI Mock' : x.kind==='gift' ? '赠送' : '积分变动');
      var ico = x.kind==='ats'
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.6"/></svg>'
        : x.kind==='mock'
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>'
        : '';
      var cost = x.cost < 0 ? '+'+fmtN(Math.abs(x.cost)) : '−'+fmtN(x.cost);
      var who = x.kind==='gift' ? '账户开通赠送' : (x.job||'');
      return '<div class="pitem">'
        +   '<span class="pk '+cls+'">'+ico+lbl+'</span>'
        +   '<div class="pwho"><b>'+esc(who)+'</b>'+(x.c?'<span>'+esc(x.c)+'</span>':'')+'</div>'
        +   '<span class="pcost '+(x.cost<0?'plus':'')+'">'+cost+'</span>'
        +   '<div class="pmt">'+fmtTs(x.ts)+'<b>余额 '+fmtN(x.bal)+'</b></div>'
        + '</div>';
    }).join('');
    renderPlgPager(totalP, pLogPage);
  }

  function spendPoints(type,k){
    var cost = PTS_COST[type];
    if(!cost) return true;
    if(PTS < cost){
      toast('积分不足：'+(type==='ats'?'ATS 优化':'AI Mock')+'需要 '+cost+' 分，当前剩 '+PTS+' 分');
      return false;
    }
    var j = findJob(k);
    PTS -= cost;
    PLOG.unshift({ ts:Date.now(), kind:type, cost:cost, bal:PTS, job:j?j.title:'', c:j?j.c:'' });
    lsSet(K_PTS, PTS); lsSet(K_PLOG, PLOG);
    pLogPage = 1;
    renderPoints();
    return true;
  }

  function renderMore(){
    var pg = $('#pager'); if(!pg) return;
    var box = $('#lxrMore');
    if(!box){
      box = document.createElement('div');
      box.id = 'lxrMore';
      box.style.cssText = 'display:flex;justify-content:center;padding:14px 0 4px';
      pg.parentNode.insertBefore(box, pg.nextSibling);
    }
    var total = (window.LXR && LXR.total) || 0;
    if(total > JOBS.length && window.LXR && LXR.loadMore){
      box.hidden = false;
      box.innerHTML = '<button class="pg" data-more type="button">加载更多（已显示 '+JOBS.length.toLocaleString()+' / 共 '+total.toLocaleString()+'）</button>';
    } else {
      box.hidden = true; box.innerHTML = '';
    }
  }

  function renderJobs(){
    var l = jobFiltered();
    var sig = filterSig();
    if(sig !== lastSig){ lastSig = sig; S.page = 1; }
    var total = Math.max(1, Math.ceil(l.length / PER));
    if(S.page > total) S.page = total;
    if(S.page < 1) S.page = 1;
    var from = (S.page-1)*PER;
    $('#rows').innerHTML = l.slice(from, from+PER).map(jobHTML).join('');
    renderPager(total, S.page);
    $('#jempty').hidden = l.length>0;
    if(l.length===0){
      var eh = $('#jempty h3'), ep = $('#jempty p');
      var narrowed = !!(S.q.trim() || activeFilters().length);
      if(S.tab==='saved'){
        if(saved.size){ eh.textContent='当前条件下没有收藏的岗位'; ep.textContent='把筛选放宽一点，或者切回推荐看看。'; }
        else { eh.textContent='还没有收藏的岗位'; ep.textContent='点岗位右侧的小爱心就能收藏，方便之后再投。'; }
      }
      else { eh.textContent='没有符合条件的岗位'; ep.textContent='换个关键词，或者把筛选条件放宽一点。'; }
      var eb = $('#emptyReset');
      if(S.q.trim()){ eb.hidden=false; eb.textContent='清空搜索'; eb.dataset.act='q'; }
      else if(activeFilters().length){ eb.hidden=false; eb.textContent='清空筛选'; eb.dataset.act='f'; }
      else { eb.hidden = true; }
    }
    var localOnly = S.level.length || S.mode.length || S.skills.length || S.payMin || S.payMax || S.postMin || S.postMax;
    var serverTotal = (window.LXR && LXR.serverActive && LXR.total && !localOnly) ? LXR.total : 0;
    $('#cTot').textContent = serverTotal || l.length;
    $('#cTot').title = serverTotal ? '服务端匹配总数；当前展示前 ' + JOBS.length + ' 条' : '';
    /* 分段计数跟着当前筛选/搜索走：其它分段临时切过去算一次再切回来 */
    $$('#seg button').forEach(function(b){
      var t = b.dataset.tab, n;
      if(t === S.tab){ n = l.length; }
      else {
        var keep = S.tab; S.tab = t; n = jobFiltered().length; S.tab = keep;
      }
      b.classList.toggle('on', t===S.tab);
      b.innerHTML = (t==='all'?'推荐':t==='saved'?'收藏':'已优化')+' <b>'+n+'</b>';
    });
    renderFilterBar(l.length);
    renderAutoBar();
    saveFilters();
    renderMore();
    if($('#fdrawer') && $('#fdrawer').classList.contains('on') && $('#fBody')) renderFilterBody();
    var fc = $('#fCount'); if(fc) fc.textContent = (window.LXR && LXR.serverActive && LXR.total) ? LXR.total : l.length;
    /* 列表不再有本地匹配分：「匹配度优先」保留位置但停用，
       并说明去哪里看真实分数（不静默失效）。 */
    if(S.sort === 'match') S.sort = 'new';
    var smBtn = $('#sortMatch');
    if(smBtn){
      smBtn.disabled = true;
      smBtn.setAttribute('aria-disabled', 'true');
      smBtn.title = '列表不再本地计算匹配分，请到「AI 选岗」查看服务端结果';
    }
    $('#sortLabel').textContent = (SORTS.filter(function(s){ return s.k===S.sort; })[0]||{t:'最新发布'}).t;
    var fr = JOBS.filter(function(j){ return j.fresh; }).length;
    $('#todayN').textContent = fr;
    $('#freshCount') && ($('#freshCount').textContent = fr);
    $$('#sortPop button').forEach(function(b){ b.classList.toggle('on', b.dataset.sort===S.sort); });
    paintBadges();
  }

  function paintBadges(){
    var aTot = QUE.ats.length, mTot = QUE.mock.length;
    var a = QUE.ats.filter(function(x){ return x.s!=='done' && !offJobs.has(x.k); }).length;
    var m = QUE.mock.filter(function(x){ return x.s!=='done' && !offJobs.has(x.k); }).length;
    var u = 0;   /* 消息接口未接：未读徽标固定为 0 */
    function set(id,n){ var el=$('#'+id); el.textContent=n; el.classList.toggle('on', n>0); }
    set('nbAts', a); set('nbMock', m); set('nbMsg', Math.max(u,0));
    $('#atsCnt').textContent = aTot; $('#mockCnt').textContent = mTot;
  }

  /* ==================================================== 队列 */
  function inQueue(type,k){ return QUE[type].some(function(x){ return sameFavJob(x.k, k); }); }
  function addQueue(type,k,status,src){
    var ex = QUE[type].filter(function(x){ return sameFavJob(x.k, k); })[0];
    if(ex){
      ex.k = k;                             /* 顺手把历史 key 归一到当前写法 */
      if(status==='run') ex.s='run';
      if(src==='fav') ex.src='fav';         /* 收藏会重新建立绑定，取消收藏时一并带走 */
      persist(type);
      return;
    }
    QUE[type].push({k:k, s:status, t:Date.now(), src:src||'manual'});
    persist(type);
  }
  /* 队列条目的 key 比对：先精确比，再按「去掉空白 + 小写」归一化比，
     避免岗位改过名/带多余空格时，旧条目和新爱心对不上而漏删 */
  function sameFavJob(a, b){
    if(a === b) return true;
    var na = String(a == null ? '' : a).replace(/\s+/g, '').toLowerCase();
    var nb = String(b == null ? '' : b).replace(/\s+/g, '').toLowerCase();
    return na !== '' && na === nb;
  }
  /* 看某个岗位是不是已收藏 / 已优化（同样走归一化比对，历史数据也能认出来） */
  function isSaved(k){
    if(window.LXR && LXR.savedKeys && LXR.savedKeys.has(k)) return true;
    if(saved.has(k)) return true;
    var hit = false;
    saved.forEach(function(s){ if(!hit && sameFavJob(s, k)) hit = true; });
    return hit;
  }
  function isOpt(k){
    if(opt.has(k)) return true;
    var hit = false;
    opt.forEach(function(s){ if(!hit && sameFavJob(s, k)) hit = true; });
    return hit;
  }
  /* 取消收藏时怎么处理队列：
     - ATS：已完成（跑过）的保留，没跑过（还在待优化）的撤掉
     - Mock：只看这个岗位的 ATS 有没有跑过——
             跑过 → 这条岗位在 Mock 里的记录（待模拟/模拟中/已模拟）统统保留
             没跑过 → 直接撤掉，不留空壳
     返回 {hit: 是否真的移除了条目, kept: 是否有记录被保留} */
  function dropFavQueue(k){
    var hit = false, kept = false;
    var atsUsed = QUE.ats.some(function(x){ return sameFavJob(x.k, k) && x.s === 'done'; });
    ['ats','mock'].forEach(function(ty){
      QUE[ty] = QUE[ty].filter(function(x){
        if(!sameFavJob(x.k, k)) return true;
        if(ty === 'ats'){
          if(x.s === 'done'){ kept = true; return true; }   /* ATS 已完成：保留记录 */
          hit = true; return false;                          /* ATS 还没跑：撤 */
        }
        if(atsUsed){ kept = true; return true; }             /* 用过 ATS：Mock 记录全留 */
        hit = true; return false;
      });
      lsSet(ty === 'ats' ? K_ATS : K_MOCK, QUE[ty]);
    });
    return {hit: hit, kept: kept};
  }
  function qState(type,k){
    var q = QUE[type].filter(function(x){ return x.k===k; })[0];
    return q ? q.s : null;
  }
  /* 收藏状态落本地：列表卡片和详情抽屉共用同一套逻辑，爱心永远同步 */
  function applySaveLocal(k, next, note){
    var held = [];
    saved.forEach(function(s){ if(sameFavJob(s, k)) held.push(s); });
    if(next){
      saved.add(k);
      addQueue('ats', k, 'wait', 'fav');
      addQueue('mock', k, 'wait', 'fav');
      toast(note || '已收藏，并同步到 ATS 与 AI Mock 队列');
    } else {
      held.forEach(function(s){ saved.delete(s); });
      var dr = dropFavQueue(k);
      toast(note || (dr.hit
        ? (dr.kept ? '已取消收藏，待办已移除，跑过的记录保留' : '已取消收藏，待办已同步移除')
        : (dr.kept ? '已取消收藏，跑过的记录保留' : '已取消收藏')));
    }
    lsSet(K_SAVED, Array.from(saved));
    renderQueue('ats'); renderQueue('mock');
    paintBadges(); renderJobs();
  }
  /* idOverride：选岗/详情里的岗位可能不在当前列表页，LXR.idByKey 查不到，
     但它们自己带着真实 job id，直接用它同步服务端收藏。 */
  function toggleSaved(k, onDone, idOverride){
    var addFav = !isSaved(k);
    var favId = idOverride || ((window.LXR && LXR.idByKey) ? LXR.idByKey.get(k) : null);
    if(favId && window.LXR && LXR.toggleFavorite){
      LXR.toggleFavorite(favId, addFav).then(function(){
        applySaveLocal(k, addFav);
        if(onDone) onDone(addFav);
      }).catch(function(err){
        var localDev = location.hostname==='localhost' || location.hostname==='127.0.0.1';
        if(err && (err.status===403 || err.status===405 || err.status===501 || (localDev && err.status===500))){
          applySaveLocal(k, addFav, addFav ? '本地只读：收藏仅保存在本机' : '本地只读：已从本机移除收藏');
          if(onDone) onDone(addFav);
        } else {
          toast('收藏同步失败，请重试');
        }
      });
    } else {
      applySaveLocal(k, addFav);
      if(onDone) onDone(addFav);
    }
    return addFav;
  }
  /* ---------- 结果记录（每次跑完存一条快照，用来对比两次） ---------- */
  var ATS_KW = ['Kubernetes','GraphQL','分布式系统','Python','SQL','单元测试','性能优化','数据管道','容器编排'];
  function hashStr(x){ var h=0; for(var i=0;i<x.length;i++){ h=(h*31+x.charCodeAt(i))>>>0; } return h; }
  function makeRun(type,k,n){
    var h = hashStr(k);
    var base = type==='ats' ? 64 + (h%11) : 68 + (h%9);           /* 首次：64–74 / 68–76 */
    var score = Math.min(96, base + (n-1)*12 + ((h>>4)%3));
    var total = type==='ats' ? 25 : 6;
    var hit = Math.round(score/100*total);
    var added = [];
    if(n>1){
      for(var i=0;i<2;i++){ added.push(ATS_KW[(h + (n-1)*7 + i*3) % ATS_KW.length]); }
    }
    return {
      t: Date.now(), n: n, score: score, hit: hit, total: total,
      ver: type==='ats' ? ('简历第 '+n+' 版') : ('第 '+n+' 轮'), added: added
    };
  }
  function qItemOf(type,k){
    var arr = QUE[type];
    for(var i=0;i<arr.length;i++){ if(arr[i].k===k) return arr[i]; }
    return null;
  }
  function lastRun(type,k){
    var it = qItemOf(type,k);
    var h = it && it.h ? it.h : [];
    return h.length ? h[h.length-1] : null;
  }
  function pushRun(type,k){
    var it = qItemOf(type,k);
    if(!it) return null;
    it.h = it.h || [];
    var run = makeRun(type, k, it.h.length + 1);
    it.h.push(run);
    if(it.h.length > 6) it.h = it.h.slice(-6);
    return run;
  }

  /* AI Mock 是否用 ATS 优化版简历出题：默认跟随是否已优化过 */
  function atsVer(k){ return lastRun('ats',k); }
  function useAts(k){ return (k in mres) ? !!mres[k] : true; }
  function setUseAts(k,v){ mres[k] = v ? 1 : 0; lsSet(K_MRES, mres); }
  function mresNote(k){
    var a = atsVer(k);
    if(!a) return useAts(k)
      ? '这个岗位还没做过 ATS 优化 · 现在开始会按原始简历出题'
      : '按原始简历出题 · 想提高命中率，可以先做一次 ATS 优化';
    return useAts(k)
      ? a.ver + ' · 命中 ' + a.hit + '/' + a.total + ' 个关键词，出题和评分都按这一版'
      : '已切回原始简历出题，ATS 优化版随时可以切回来';
  }

  function isDone(type,k){
    if(type==='ats') return isOpt(k);
    return qState(type,k)==='done';
  }
  function markDone(type,k){
    if(offJobs.has(k)){ toast('该岗位已下线，不能再开始'+(type==='ats'?'优化':'模拟')); return false; }
    if(!spendPoints(type,k)) return false;
    var q = qItemOf(type,k);
    if(q){ q.s='done'; } else { q = {k:k, s:'done', t:Date.now()}; QUE[type].push(q); }
    var run = pushRun(type,k);
    if(type==='mock' && run){
      var av = atsVer(k), on = useAts(k) && av;
      if(on){
        /* 口径：按 ATS 优化版的关键词覆盖度评分（不是额外加分） */
        var cov = av.total ? av.hit / av.total : 0;
        run.score = Math.min(96, Math.round(56 + cov * 40 + (run.n - 1) * 3));
        run.hit = Math.round(run.score / 100 * run.total);
        run.cal = 'ats';
      }
      run.res = on ? av.ver : '原始简历';
    }
    if(type==='ats'){ opt.add(k); lsSet(K_OPT,Array.from(opt)); }
    persist(type);
    return true;
  }
  function resetDone(type,k){
    var q = QUE[type].filter(function(x){ return x.k===k; })[0];
    if(q){ q.s='wait'; } else { QUE[type].push({k:k,s:'wait',t:Date.now()}); }
    if(type==='ats'){ opt.delete(k); lsSet(K_OPT,Array.from(opt)); }
    persist(type);
  }

  function persist(type){
    lsSet(type==='ats'?K_ATS:K_MOCK, QUE[type]);
    paintBadges();
    if($('#rows')) renderJobs();
  }

  function qItemHTML(type,it,plain){
    var j = findJob(it.k); if(!j) return '';
    var off = offJobs.has(it.k);
    var deco = off && !plain;
    var pil = it.s==='done'
            ? '<span class="pil done"><i></i>'+(type==='ats'?'已优化':'已模拟')+'</span>'
            : it.s==='run'
            ? '<span class="pil run"><i></i>'+(type==='ats'?'优化中':'模拟中')+'</span>'
            : '<span class="pil wait"><i></i>'+(type==='ats'?'待优化':'待模拟')+'</span>';
    var main = it.s==='done' ? '查看结果' : it.s==='run' ? '继续' : (type==='ats'?'开始优化':'开始模拟');
    var d = new Date(it.t);
    return '<div class="qit'+(deco?' off':'')+'">'
      +   '<div class="tile">'+esc(j.i)+'</div>'
      +   '<div>'
      +     '<div class="jt">'+esc(j.title)+'</div>'
      +     '<div class="jc">'+esc(j.c)+' · '+esc(j.city)+' · '+esc(j.level)+'</div>'
      +     '<div class="jmeta"><span class="m">加入于 '+(d.getMonth()+1)+' 月 '+d.getDate()+' 日</span>'
      +       '<span class="m pay">'+esc(j.payText)+'</span></div>'
      +   '</div>'
      +   '<div class="qside">'
      +     pil
      +     '<button class="act '+(type==='ats'?'ats':'mock')+'" data-run="'+type+'" data-k="'+esc(it.k)+'"'+((off && it.s!=='done')?' disabled':'')+'>'+(deco && it.s!=='done' ? '已下线' : main)+'</button>'
      +     '<button class="ico" data-del="'+type+'" data-k="'+esc(it.k)+'" aria-label="移除">'+IC.trash+'</button>'
      +   '</div>'
      +   (deco?'<div class="offcut"><i></i><b>该岗位已下线 · '+(it.s==='done'?'不能再重跑':'暂时不能开始')+'</b><i></i></div>':'')
      + '</div>';
  }

  function dItemHTML(type,it,plain){
    var j = findJob(it.k); if(!j) return '';
    var off = offJobs.has(it.k);
    var deco = off && !plain;
    var h = it.h || [];
    if(!h.length) h = [makeRun(type,it.k,1)];
    var last = h[h.length-1], prev = h.length>1 ? h[h.length-2] : null;
    var d = new Date(last.t);
    var dateStr = (d.getMonth()+1)+' 月 '+d.getDate()+' 日';
    var unit = type==='ats' ? '%' : '分';
    var meta = last.ver + ' · ' + dateStr + ' · '
             + (type==='ats' ? ('命中 '+last.hit+'/'+last.total+' 个关键词') : ((last.res?last.res+' · ':'')+'覆盖 '+last.total+' 道题'+((last.cal==='ats')?' · 按 ATS 版口径评分':'')));
    var trend;
    if(prev){
      var dd = last.score - prev.score;
      trend = '<div class="dtrend"><span>上次 '+prev.score+unit+'</span><span class="arr">→</span>'
            + '<b class="now">'+last.score+unit+'</b>'
            + (dd>0 ? '<span class="up">+'+dd+'</span>' : dd<0 ? '<span class="down">'+dd+'</span>' : '')
            + (last.added && last.added.length ? '<span class="dadd">补上 '+last.added.map(esc).join('、')+'</span>' : '')
            + '</div>';
    } else {
      trend = '<div class="dtrend"><span>首次结果，再跑一次就会记下对比</span></div>';
    }
    return '<div class="ditem'+(deco?' off':'')+'">'
      +   '<div class="tile">'+esc(j.i)+'</div>'
      +   '<div>'
      +     '<div class="jt">'+esc(j.title)+'</div>'
      +     '<div class="jc">'+esc(j.c)+' · '+esc(j.city)+' · '+esc(j.level)+'</div>'
      +     '<div class="dmeta">'+esc(meta)+'</div>'
      +     trend
      +   '</div>'
      +   '<div class="dside">'
      +     '<div class="dscore"><span class="bg">'+last.score+'<i>'+unit+'</i></span>'
      +       '<span class="bbar"><em style="width:'+last.score+'%"></em></span></div>'
      +     '<div class="dacts">'
      +       '<button class="act '+(type==='ats'?'ats':'mock')+' done" data-run="'+type+'" data-k="'+esc(it.k)+'">查看结果</button>'
      +       (off?'':'<button class="mini" data-rerun="'+type+'" data-k="'+esc(it.k)+'">重跑</button>')
      +       '<button class="ico" data-del="'+type+'" data-k="'+esc(it.k)+'" aria-label="移除">'+IC.trash+'</button>'
      +     '</div>'
      +   '</div>'
      +   (deco?'<div class="offcut"><i></i><b>该岗位已下线 · 不能再重跑</b><i></i></div>':'')
      + '</div>';
  }

  var dOpen = {ats:true, mock:true}, dAll = {ats:false, mock:false};
  var oOpen = {ats:true, mock:true};
  var qTab = {ats:'wait', mock:'wait'};
  var qPage = {ats:{wait:1,done:1,off:1,all:1}, mock:{wait:1,done:1,off:1,all:1}};
  var QPER = 10;

  /* 按浏览器可视高度算能整行放下多少条，避免半行/大片留白 */
  function fitQueueHeight(type){
    var sc = document.getElementById(type==='ats'?'atsScroll':'mockScroll');
    if(!sc || !sc.offsetParent) return;
    sc.style.maxHeight = '';
    var pager = document.getElementById(type==='ats'?'atsPager':'mockPager');
    var pgh = (pager && !pager.hidden) ? pager.getBoundingClientRect().height : 0;
    var vh = document.documentElement.clientHeight;
    var avail = vh - sc.getBoundingClientRect().top - 40 - pgh;
    if(avail < 80) return;
    var rows = Array.prototype.slice.call(sc.querySelectorAll('.qit,.ditem,.dhead,.pend-empty')).filter(function(el){
      return el.offsetParent !== null && !el.closest('[hidden]');
    });
    if(!rows.length || sc.scrollHeight <= avail) return;
    sc.style.maxHeight = avail + 'px';
  }
  var fitT = null;
  window.addEventListener('resize', function(){
    clearTimeout(fitT);
    fitT = setTimeout(function(){ fitQueueHeight('ats'); fitQueueHeight('mock'); }, 120);
  });

  function qSegHTML(type, c, tab){
    var L = type==='ats' ? {wait:'待优化',done:'已完成'} : {wait:'待模拟',done:'已模拟'};
    return [['all','全部',c.all],['wait',L.wait,c.wait],['done',L.done,c.done],['off','已下线',c.off]].map(function(x){
      return '<button type="button" class="qs'+(x[0]==='off'?' qsoff':'')+(tab===x[0]?' on':'')+'" data-qseg="'+type+'" data-sg="'+x[0]+'">'
        + x[1] + ' <b>' + x[2] + '</b></button>';
    }).join('');
  }

  function renderQueue(type){
    var listEl = $(type==='ats'?'#atsList':'#mockList');
    var emptyEl = $(type==='ats'?'#atsEmpty':'#mockEmpty');
    var qEl = $(type==='ats'?'#atsQ':'#mockQ');
    var segEl = $(type==='ats'?'#atsSeg':'#mockSeg');
    var q = (qEl.value||'').trim().toLowerCase();
    var all = QUE[type];
    var match = function(it){
      if(!q) return true;
      var j = findJob(it.k); if(!j) return false;
      return (j.title+j.c+j.city+j.ind).toLowerCase().indexOf(q)>-1;
    };
    var shown = all.filter(match);
    var offShown = shown.filter(function(it){ return offJobs.has(it.k); });
    var live = shown.filter(function(it){ return !offJobs.has(it.k); });
    var pending = live.filter(function(it){ return it.s!=='done'; });
    var done = live.filter(function(it){ return it.s==='done'; }).sort(function(a,b){
      var ha=(a.h&&a.h.length?a.h[a.h.length-1].t:0), hb=(b.h&&b.h.length?b.h[b.h.length-1].t:0);
      return hb-ha;
    });

    /* 全局计数（不受搜索影响），分段用 */
    var aLive = all.filter(function(it){ return !offJobs.has(it.k); });
    var aDone = aLive.filter(function(it){ return it.s==='done'; });
    var aWait = aLive.filter(function(it){ return it.s!=='done'; });
    var aOff = all.length - aLive.length;
    var tab = qTab[type] || 'all';
    if(segEl) segEl.innerHTML = qSegHTML(type, {all:all.length, wait:aWait.length, done:aDone.length, off:aOff}, tab);

    /* 三个大分类分页：每页 10 条 */
    var total = tab==='done' ? done.length : tab==='off' ? offShown.length : pending.length;
    var pages = Math.max(1, Math.ceil(total / QPER));
    var pg = Math.min(Math.max(1, qPage[type][tab] || 1), pages);
    qPage[type][tab] = pg;
    var from = (pg - 1) * QPER;

    var note = '';
    if(tab==='wait'){
      listEl.hidden = false;
      listEl.innerHTML = pending.slice(from, from+QPER).map(function(it){ return qItemHTML(type,it); }).join('');
      if(!pending.length && all.length) note = '待处理已清空，切到「'+(type==='ats'?'已完成':'已模拟')+'」或「已下线」查看。';
    } else if(tab==='done'){
      listEl.hidden = true; listEl.innerHTML = '';
      if(!done.length) note = '这个筛选下还没有记录。';
    } else if(tab==='off'){
      listEl.hidden = true; listEl.innerHTML = '';
      if(!offShown.length) note = '没有已下线的岗位。';
    } else {
      /* 全部：待优化单独成段（最多 10 条），已完成 / 已下线各取前 10 条 */
      listEl.hidden = false;
      listEl.innerHTML = pending.length
        ? '<div class="dsec" data-open="1"><div class="dhead phead">'
          + '<span class="seic wait"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="4.5"/></svg></span>'
          + '<span class="secl">'+(type==='ats'?'待优化':'待模拟')+' <b>'+pending.length+'</b> 份</span><span class="dline"></span></div>'
          + '<div class="dbody">'+pending.slice(0, QPER).map(function(it){ return qItemHTML(type,it); }).join('')+'</div>'
          + (pending.length>QPER ? '<div class="dmore">还有 '+(pending.length-QPER)+' 条，切到「'+(type==='ats'?'待优化':'待模拟')+'」翻页查看</div>' : '')
          + '</div>'
        : ((live.length || offShown.length) ? '' : '<div class="pend-empty">待处理已清空，下面的「已完成」里都是跑过的岗位。</div>');
    }
    if(note){
      listEl.hidden = false;
      listEl.innerHTML = '<div class="pend-empty">'+note+'</div>';
    }

    /* 已下线段 */
    var osec = $(type==='ats'?'#atsOffSec':'#mockOffSec');
    var obody = $(type==='ats'?'#atsOffBody':'#mockOffBody');
    var on = $(type==='ats'?'#atsOffN':'#mockOffN');
    if(osec){
      var showOff = (tab==='all' || tab==='off') && offShown.length>0;
      osec.hidden = !showOff;
      if(tab==='off'){
        osec.setAttribute('data-solo','1');
        osec.setAttribute('data-open','1');
      } else {
        osec.removeAttribute('data-solo');
        osec.setAttribute('data-open', oOpen[type] ? '1' : '0');
      }
      var ot = $(type==='ats'?'#atsOffT':'#mockOffT');
      if(ot) ot.textContent = (tab==='off') ? '' : (oOpen[type] ? '收起' : '展开');
      if(on) on.textContent = offShown.length;
      offShown.sort(function(a,b){ return (a.s==='done'?1:0)-(b.s==='done'?1:0); });
      if(obody){
        if(tab==='off'){
          obody.innerHTML = offShown.slice(from, from+QPER).map(function(it){
            return it.s==='done' ? dItemHTML(type,it,true) : qItemHTML(type,it,true);
          }).join('');
        } else {
          obody.innerHTML = offShown.slice(0, QPER).map(function(it){
            return it.s==='done' ? dItemHTML(type,it) : qItemHTML(type,it);
          }).join('')
          + (offShown.length>QPER ? '<div class="dmore">还有 '+(offShown.length-QPER)+' 条，切到「已下线」翻页查看</div>' : '');
        }
      }
    }

    /* 已完成段 */
    var dsec = $(type==='ats'?'#atsDsec':'#mockDsec');
    var dbody = $(type==='ats'?'#atsDoneBody':'#mockDoneBody');
    var dn = $(type==='ats'?'#atsDoneN':'#mockDoneN');
    var dt = $(type==='ats'?'#atsDoneT':'#mockDoneT');
    if(dsec){
      var showDone = (tab==='all' || tab==='done') && done.length>0;
      dsec.hidden = !showDone;
      if(tab==='done'){
        dsec.setAttribute('data-solo','1');
        dsec.setAttribute('data-open','1');
      } else {
        dsec.removeAttribute('data-solo');
        dsec.setAttribute('data-open', dOpen[type] ? '1' : '0');
      }
      if(dt) dt.textContent = (tab==='done') ? '' : (dOpen[type] ? '收起' : '展开');
      if(dn) dn.textContent = done.length;
      if(dbody){
        var dRows = (tab==='done') ? done.slice(from, from+QPER) : (dAll[type] ? done : done.slice(0, QPER));
        dbody.innerHTML = dRows.map(function(it){ return dItemHTML(type,it); }).join('');
        if(tab!=='done' && !dAll[type] && done.length>QPER){
          dbody.innerHTML += '<button class="dmore" type="button" data-dmore="'+type+'">展开全部 '+done.length+' 份记录</button>';
        }
      }
    }

    var clr = $(type==='ats'?'#atsClear':'#mockClear');
    if(clr) clr.style.display = all.length ? '' : 'none';
    if(all.length===0){
      emptyEl.hidden = false;
      $(type==='ats'?'#atsEmptyT':'#mockEmpty h3').textContent = '暂时还没有'+(type==='ats'?'需要优化的岗位':'模拟面试的岗位');
      $(type==='ats'?'#atsEmptyP':'#mockEmpty p').textContent = '在岗位搜索里收藏岗位，或点「'+(type==='ats'?'ATS 优化':'AI Mock')+'」选「稍后优化」，就会出现在这里。';
    } else if(pending.length===0 && done.length===0 && offShown.length===0 && !note){
      emptyEl.hidden = false;
      $(type==='ats'?'#atsEmptyT':'#mockEmpty h3').textContent = '没有匹配的岗位';
      $(type==='ats'?'#atsEmptyP':'#mockEmpty p').textContent = '换个关键词试试，队列里的岗位还在。';
    } else {
      emptyEl.hidden = true;
    }
    /* 分页条：待优化 / 已完成 / 已下线 三个分类分页，每页 10 条 */
    var pagerEl = $(type==='ats'?'#atsPager':'#mockPager');
    if(pagerEl){
      if(tab==='all' || pages<=1){
        pagerEl.hidden = true; pagerEl.innerHTML = '';
      } else {
        pagerEl.hidden = false;
        pagerEl.innerHTML = '<span>共 <b>'+total+'</b> 条 · 每页 '+QPER+' 条</span><span class="qbtns">'
          + '<button type="button" data-qpage="'+type+'" data-pd="-1"'+(pg<=1?' disabled':'')+'>‹ 上一页</button>'
          + '<span class="cur">'+pg+' / '+pages+'</span>'
          + '<button type="button" data-qpage="'+type+'" data-pd="1"'+(pg>=pages?' disabled':'')+'>下一页 ›</button></span>';
      }
    }
    fitQueueHeight(type);
    paintBadges();
  }

  /* ==================================================== 弹窗 */
  function openAsk(type,k){
    var j = findJob(k); if(!j) return;
    askCtx = {type:type,k:k};
    $('#askBadge').textContent = type==='ats'?'ATS OPTIMIZE':'AI MOCK';
    $('#askTitle').textContent = type==='ats'?'现在就开始 ATS 优化吗？':'现在就开始 AI Mock 吗？';
    $('#askTile').textContent = j.i;
    $('#askJob').textContent = j.title;
    $('#askMeta').textContent = j.c+' · '+j.city;
    $('#askNote').textContent = '现在开始会直接进入'+(type==='ats'?'优化页':'模拟练习页')+'；也可以先放进列表，等准备好再来处理。';
    $('#askLater').textContent = type==='ats'?'稍后优化':'稍后练习';
    $('#askNow').textContent = type==='ats'?'立即优化':'立即开始';
    $('#askMask').classList.add('on');
  }
  function closeAsk(){ $('#askMask').classList.remove('on'); askCtx=null; }

  /* 没做 ATS 优化时，开始模拟前的提醒弹窗 */
  var gdK = null;
  function openGuard(k){
    var j = findJob(k); if(!j) return;
    gdK = k;
    $('#gdTile').textContent = j.i;
    $('#gdJob').textContent = j.title;
    $('#gdMeta').textContent = j.c + ' · ' + j.city;
    $('#gdMask').classList.add('on');
  }
  function closeGuard(){ $('#gdMask').classList.remove('on'); gdK = null; }

  /* 删除记录确认 */
  var delCtx = null;
  function openDel(type,k){
    var j = findJob(k); if(!j) return;
    delCtx = {type:type, k:k};
    $('#delBadge').textContent = type==='ats' ? '删除 ATS 记录' : '删除模拟记录';
    $('#delTile').textContent = j.i;
    $('#delJob').textContent = j.title;
    $('#delMeta').textContent = j.c + ' · ' + j.city;
    $('#delNote').textContent = type==='ats'
      ? '删除后，这个岗位的 ATS 优化结果和历次快照（每一版的关键词命中）都会一并删除，且无法恢复。AI Mock 里的模拟记录不受影响。'
      : '删除后，这个岗位的模拟记录和面试报告（分项评分、逐题回答）都会一并删除，且无法恢复。ATS 优化记录不受影响。';
    $('#delMask').classList.add('on');
  }
  function closeDel(){ $('#delMask').classList.remove('on'); delCtx = null; }
  function doRemove(type,k,verbose){
    QUE[type] = QUE[type].filter(function(x){ return x.k!==k; });
    if(type==='ats'){ opt.delete(k); lsSet(K_OPT, Array.from(opt)); }
    persist(type);
    renderQueue(type);
    if(type==='ats') renderQueue('mock');
    renderJobs();
    toast(verbose ? (type==='ats' ? '已删除这条 ATS 记录' : '已删除这条模拟记录')
                  : (type==='ats' ? '已从这个岗位移除 ATS 优化' : '已从这个岗位移除 AI Mock'));
  }
  function guardStartRaw(){
    var k = gdK; if(!k) return;
    closeGuard();
    setUseAts(k, 0);
    openRunner('mock', k); openSim(k);
    toast('已按原始简历开始模拟');
  }

  function onAskNow(){
    if(!askCtx) return;
    var type=askCtx.type, k=askCtx.k;
    closeAsk();
    if(type==='ats'){ startOpt(k); return; }
    if(!markDone(type,k)) return;
    go(type); openRunner(type,k); renderJobs();
    toast('已开始 AI Mock，正在出题');
  }
  function onAskLater(){
    if(!askCtx) return;
    var type=askCtx.type, k=askCtx.k;
    addQueue(type,k,'wait'); closeAsk(); renderQueue(type); renderJobs();
    toast('已放入'+(type==='ats'?' ATS 优化':' AI Mock')+'列表，随时可以从左侧进入');
  }

  /* ---------- 面试基因：按公司/岗位推导一版面试大纲 ---------- */
  function dnaOf(j){
    var s0 = (j.ind||'')+' '+(j.c||'')+' '+(j.title||'')+' '+(j.fn||'');
    var style, genes, note;
    if(/Health|Bio|Med|Clinic|Pharma|Hospital|Care/i.test(s0)){
      style='合规敏感型'; genes=['流程与证据','风险边界','跨团队协作'];
      note='医疗健康业务先看合规边界，再谈技术：每个结论都要有依据。';
    } else if(/Fin|Bank|Capital|Pay|Quant|Asset|Secur|Trading/i.test(s0)){
      style='数字严谨型'; genes=['风控意识','误差与边界','口径一致'];
      note='金融背景的面试官对数字敏感：结论后面要跟口径、来源和边界。';
    } else if(/Robot|Robotic|AI|Vision|Chip|Semiconductor|Embedded|Auto|Hardware/i.test(s0)){
      style='工程落地型'; genes=['设计与取舍','失败定位','量化结果'];
      note='工程团队更在意「你怎么做的」：设计理由、踩过的坑、最后的数据。';
    } else if(/Design|Product|Brand|Studio|Creative|Content|Market|Growth/i.test(s0)){
      style='协作取舍型'; genes=['约束下取舍','用户证据','跨职能说服'];
      note='这类岗位会追问你在约束下删掉了什么，以及怎么让别人点头。';
    } else {
      style='结构化追问型'; genes=['STAR 结构','结果导向','复盘能力'];
      note='面试官按大纲层层追问，答案要扛得住「然后呢」和「为什么」。';
    }
    var rounds = [
      {n:'自我介绍', d:'1 分钟', w:10, p:'把最近一段和 JD 对齐的经历讲清楚，别铺陈。'},
      {n:'项目深挖', d:'8 分钟', w:25, p:'一个项目：目标 → 做法 → 指标 → 差在哪。'},
      {n:'技术追问', d:'6 分钟', w:25, p:'JD 里的关键词，要能讲出真实使用场景和坑。'},
      {n:'场景推演', d:'5 分钟', w:20, p:'给一个真实约束（两周交付 / 线上故障），问你怎么排。'},
      {n:'行为面', d:'3 分钟', w:12, p:'冲突、复盘、主动性，各准备一个具体例子。'},
      {n:'反问', d:'2 分钟', w:8, p:'问出岗位的真实约束，而不是问福利。'}
    ];
    return {style:style, genes:genes, note:note, rounds:rounds};
  }

  function dnaHTML(j){
    var d = dnaOf(j);
    return '<div class="rsec"><h4 class="dnah4">面试基因 · '+esc(j.c)+'<span class="rtag">'+esc(d.style)+'</span></h4>'
      + '<p class="dnanote">'+esc(d.note)+'</p>'
      + '<div class="dnachips">'+d.genes.map(function(g){ return '<span class="rchip">'+esc(g)+'</span>'; }).join('')+'</div>'
      + '<div class="dnalist">'
      + d.rounds.map(function(r,i){
          return '<div class="dnarow">'
            + '<span class="dix">'+('0'+(i+1)).slice(-2)+'</span>'
            + '<div class="dnamain"><b>'+esc(r.n)+'<i>'+esc(r.d)+'</i></b><p>'+esc(r.p)+'</p></div>'
            + '<span class="dnaw">'+r.w+'%</span>'
            + '<span class="dnabar"><em style="width:'+Math.round(r.w*2.6)+'%"></em></span>'
            + '</div>';
        }).join('')
      + '</div>'
      + '<p class="dnafoot">开始后进入模拟环境：一次一题，按大纲走完 6 个环节，结束给反馈。</p></div>';
  }

  /* ---------- 模拟用的 6 道题（与大纲环节一一对应） ---------- */
  function mockQs(j,k,onM,avM){
    var kw = ATS_KW[hashStr(k)%ATS_KW.length];
    return [
      {sec:'自我介绍', q: onM
        ? '自我介绍：用 ATS 优化版（'+avM.ver+'）的表述讲清技术栈，以及最近一段 '+j.fn+' 经历。'
        : '自我介绍：用 60 秒讲清技术栈，以及最近一段和 '+j.fn+' 相关的经历。'},
      {sec:'项目深挖', q:'挑一个你独立负责的项目：目标是什么，指标怎么定的，最后差在哪。'},
      {sec:'技术追问', q:'挑一个这份 JD 里常见的核心技术点，讲一次你实际用它的经历，包括踩过的坑。'},
      {sec:'场景推演', q:'如果这个岗位只有两周交付时间，你会怎么排优先级？'},
      {sec:'行为面', q:'讲一次你和队友意见冲突，最后怎么收敛的。'},
      {sec:'反问', q:'反问环节：你会问面试官哪两个问题？'}
    ];
  }

  /* ==================================================== 优化 / 模拟页 */
  /* ==================================================== ATS：执行优化 → 左右对比 → 采纳 → 保存 */
  var K_RES='lrx_app_res', K_RES_CUR='lrx_app_rescur';
  var resData = lsGet(K_RES, null);
  if(!resData){
    resData = {
      folders:[{id:'f0',name:'默认'},{id:'f1',name:'投技术岗'},{id:'f2',name:'投数据岗'}],
      items:[
        {id:'r0',name:'Resume_General_Master.pdf',folder:'f0',ver:'原始简历',vnum:1,size:'208 KB',upd:'11 月 28 日',score:null,jobKey:null,job:'通用版',accept:null},
        {id:'r1',name:'Resume_Data_2027_Summer.pdf',folder:'f2',ver:'原始简历',vnum:1,size:'176 KB',upd:'11 月 12 日',score:null,jobKey:null,job:'数据岗版',accept:null}
      ]
    };
    lsSet(K_RES, resData);
  }
  /* 服务端简历可用时，用它替换演示简历 */
  if(window.LXR && LXR.resumesReady){
    resData = { folders:[{id:'f0',name:'默认'}], items:(LXR.resumeItems||[]).slice() };
    lsSet(K_RES, resData);
  }
  /* 老数据回填：有岗位、有匹配分的都是当年 ATS 优化出来的版本 */
  var resBack = false;
  resData.items.forEach(function(it){
    if(it.jobKey && it.score!=null){
      if(it.ats===undefined){ it.ats = true; resBack = true; }
      if(!it.company){ it.company = String(it.jobKey).split('|')[0]; resBack = true; }
    }
  });
  if(resBack) lsSet(K_RES, resData);
  var resCur = lsGet(K_RES_CUR, 'r0');
  if(window.LXR && LXR.resumesReady){
    var curHit = false;
    resData.items.forEach(function(it){ if(it.id===resCur) curHit = true; });
    if(!curHit){ resCur = resData.items.length ? resData.items[0].id : ''; lsSet(K_RES_CUR, resCur); }
  }
  function saveRes(){ lsSet(K_RES, resData); }
  function resFolderName(id){ for(var i=0;i<resData.folders.length;i++){ if(resData.folders[i].id===id) return resData.folders[i].name; } return '未分类'; }
  function nextResVer(k){ var n=1; resData.items.forEach(function(it){ if(it.jobKey===k) n=Math.max(n,(it.vnum||1)+1); }); return n; }
  function resNameParts(j){
    var comp = String((j && j.c) || 'Company').split(/[ ,·]/)[0];
    var role = String((j && j.title) || 'Role').split(',')[0].trim();
    var abbr = role.split(/\s+/).map(function(w){ return (w[0]||''); }).join('').toUpperCase().slice(0,3) || 'CV';
    return {comp:comp, role:role, abbr:abbr};
  }
  function atsAutoName(j, ver){
    var t = resNameParts(j);
    return 'Resume_' + t.comp + '_' + t.abbr + '_v' + ver + '.pdf';
  }

  function resumeBase(j){
    return [
      {h:'概要 · SUMMARY', lines:[
        'MS Computer Science · 2027 届 · 目标岗位 '+(j.fn||'技术岗'),
        '2 段实习 · 1 篇论文 · 熟悉 Python / C++ / SQL'
      ]},
      {h:'实习经历 · EXPERIENCE', lines:[
        '仿真与数据组（2026.06–2026.09）',
        '负责仿真平台的测试与回归，维护 30+ 个用例。',
        '参与数据处理流程重构，缩短离线任务耗时。'
      ]},
      {h:'项目 · 分布式任务调度', lines:[
        '用 Python + Redis 搭了个小型任务队列，支持失败重试。',
        'MySQL 存任务状态，写了基础监控面板。'
      ]},
      {h:'技能 · SKILLS', lines:['Python · C++ · SQL · PyTorch · Git · Docker']},
      {h:'教育 · EDUCATION', lines:['某某大学 · 计算机科学硕士（2025–2027）','GPA 3.8 / 4.0 · 校级奖学金']}
    ];
  }

  function optChanges(j){
    var h = hashStr(key(j));
    var kw = [ATS_KW[h%9], ATS_KW[(h+4)%9], ATS_KW[(h+7)%9]];
    return [
      {id:0, sec:0, line:1, w:3, kind:'关键词补全', label:'补 '+kw[0]+' / '+kw[1],
       after:'2 段实习 · 1 篇论文 · 熟悉 Python / C++ / SQL · '+kw[0]+' / '+kw[1]},
      {id:1, sec:1, line:1, w:5, kind:'量化改写', label:'覆盖率 60% → 85%',
       after:'主导仿真平台的测试与回归：用例从 30 个扩到 120 个，覆盖率 60% → 85%，回归耗时缩短 40%。'},
      {id:2, sec:1, line:2, w:4, kind:'结果导向', label:'补一条量化结果',
       after:'重构离线数据管道（'+kw[1]+'），批处理从 6 小时降到 2.5 小时，每天稳定处理 20 万条。'},
      {id:3, sec:2, line:0, w:4, kind:'关键词补全', label:'补 '+kw[2],
       after:'用 Python + Redis + '+kw[2]+' 搭任务调度系统，支持失败重试与幂等，峰值 800 QPS。'},
      {id:4, sec:3, line:0, w:2, kind:'技能对齐', label:'补齐 JD 关键词',
       after:'Python · C++ · SQL · PyTorch · Git · Docker · '+kw[0]+' · '+kw[2]},
      {id:5, sec:4, line:2, add:true, w:2, kind:'新增一行', label:'补一条证书',
       after:'证书 · AWS Certified Cloud Practitioner（2026）'}
    ];
  }

  var atsOpt = null, optTimer = null, svFolder = null;
  var OPT_STEPS = ['解析 JD 里的关键词','对齐你的经历与项目条目','把要点改写成结果导向','按 ATS 规则校验排版','生成左右对比版本'];

  function optScore(){ var sc=atsOpt.base; atsOpt.changes.forEach(function(c){ if(atsOpt.acc[c.id]) sc+=c.w; }); return Math.min(96, sc); }
  function optAccepted(){ var n=0; atsOpt.changes.forEach(function(c){ if(atsOpt.acc[c.id]) n++; }); return n; }

  function optStageHTML(){
    return '<div class="optwrap">'
      + '<div class="optbig">正在按「'+esc(atsOpt.j.title)+'」改写简历…</div>'
      + '<div class="optsub">只改这个岗位在意的部分，原文不动，改完给你左右对照</div>'
      + '<div class="optbar"><i id="optFill"></i></div>'
      + '<ul class="optsteps">'+OPT_STEPS.map(function(t,i){
          return '<li class="ostep" id="os'+i+'"><span class="ok">✓</span><span>'+t+'</span></li>';
        }).join('')+'</ul></div>';
  }

  function realResumeId(){
    var hit = null;
    resData.items.forEach(function(it){
      if(!it.realId) return;
      if(!hit || it.ver === '主简历') hit = it;
    });
    return hit ? hit.realId : null;
  }

  function renderAts(j,k,head){
    var stored = REAL_ATS[k];
    if(stored && stored.data){
      atsOpt = {j:j, k:k, head:head, base:stored.base || 55, baseVer:1, real:true,
        realData:stored.data, resumeData:stored.data.resume_data, optimizationId:stored.data.optimization_id,
        sections:stored.sections || [], changes:stored.changes || [], acc:stored.acc || {}, saved:stored.saved || null};
      $('#atsRunner').innerHTML = head + cmpHTML();
      return;
    }
    var resumeId = realResumeId();
    if(resumeId && window.LXR && LXR.optimizeResume && !isDone('ats',k)){
      startRealAts(j,k,head,resumeId);
      return;
    }
    renderAtsDemo(j,k,head);
  }

  function renderAtsDemo(j,k,head){
    var done = isDone('ats',k), lastA = lastRun('ats',k);
    var base = lastA ? (lastA.baseScore!=null ? lastA.baseScore : lastA.score) : makeRun('ats',k,1).score;
    var changes = optChanges(j), acc = {};
    if(lastA && lastA.accMap){
      changes.forEach(function(c){ acc[c.id] = lastA.accMap[c.id] ? 1 : 0; });
    } else {
      changes.forEach(function(c){ acc[c.id]=1; });
    }
    var savedInfo = null;
    if(lastA && lastA.resId){
      var rs = resById(lastA.resId);
      if(rs) savedInfo = {id:rs.id, name:rs.name, folder:rs.folder, auto:!!rs.auto};
    }
    var orig = null;
    if(savedInfo && lastA){
      var oa = {}; changes.forEach(function(c){ oa[c.id] = acc[c.id] ? 1 : 0; });
      orig = {score:lastA.score, hit:lastA.hit, acc:oa};
    }
    atsOpt = {j:j, k:k, head:head, base:base, baseVer:lastA?lastA.n:1, changes:changes, acc:acc, saved:savedInfo, orig:orig};
    if(done){ $('#atsRunner').innerHTML = head + cmpHTML(); return; }
    $('#atsRunner').innerHTML = head + optStageHTML();
    animateOpt();
  }

  function animateOpt(){
    clearTimeout(optTimer);
    var i = 0;
    function tick(){
      var el = $('#os'+i); if(el) el.classList.add('on');
      i++;
      var fill = $('#optFill'); if(fill) fill.style.width = Math.round(i/OPT_STEPS.length*100)+'%';
      if(i < OPT_STEPS.length){ optTimer = setTimeout(tick, 400); return; }
      optTimer = setTimeout(function(){
        if(!atsOpt) return;
        ensureAtsDone(atsOpt.k, atsOpt.base);
        autoArchiveAts();
        $('#atsRunner').innerHTML = atsOpt.head + cmpHTML();
        var pil = $('#atsRunner .pil');
        if(pil){ pil.className='pil done'; pil.innerHTML='<i></i>已优化'; }
        renderQueue('ats'); renderJobs();
        toast('优化完成：已自动存入简历管理，逐条采纳后可再保存一个新版本');
      }, 480);
    }
    tick();
  }

  var REAL_SECTION_LABEL = {summary:'个人简介', skills:'技能', experience:'经历', education:'教育',
    projects:'项目', certifications:'证书', contact:'联系方式'};

  function sectionsFromOriginal(od){
    od = od || {};
    var sections = [];
    function push(key, h, lines){
      lines = (lines || []).filter(function(x){ return String(x||'').trim(); });
      if(lines.length) sections.push({key:key, h:h, lines:lines.map(String)});
    }
    push('summary', '个人简介', [od.summary]);
    push('skills', '技能', (od.skills || []).map(String));
    var exp = [];
    (od.experience || []).forEach(function(e){
      exp.push([e.title, e.company, e.location, e.period].filter(Boolean).join(' · '));
      (e.highlights || []).forEach(function(x){ exp.push(String(x)); });
    });
    push('experience', '经历', exp);
    var edu = [];
    (od.education || []).forEach(function(e){
      edu.push([e.degree, e.school, e.major, e.period, e.gpa].filter(Boolean).join(' · '));
    });
    push('education', '教育', edu);
    var proj = [];
    (od.projects || []).forEach(function(p){
      proj.push([p.name, p.role, p.period].filter(Boolean).join(' · '));
      if(p.description) proj.push(String(p.description));
      (p.highlights || []).forEach(function(x){ proj.push(String(x)); });
    });
    push('projects', '项目', proj);
    push('certifications', '证书', (od.certifications || []).map(String));
    return sections;
  }

  function mapRealOptimization(data){
    var sections = sectionsFromOriginal(data.original_data || {});
    function sectionIndex(key){
      for(var i=0;i<sections.length;i++){ if(sections[i].key===key) return i; }
      sections.push({key:key, h:REAL_SECTION_LABEL[key] || '其他', lines:[]});
      return sections.length - 1;
    }
    var changes = [];
    (data.change_items || []).forEach(function(item, idx){
      var key = String(item.section || '').toLowerCase();
      if(!REAL_SECTION_LABEL[key]) key = 'summary';
      var sec = sectionIndex(key);
      var before = String(item.before || '').trim();
      var line = -1;
      if(before){
        sections[sec].lines.some(function(text, li){
          if(text.trim() === before || text.indexOf(before) > -1){ line = li; return true; }
          return false;
        });
      }
      var add = !before || line < 0;
      changes.push({
        id: idx, sec: sec, line: add ? sections[sec].lines.length : line, add: add,
        before: before, after: String(item.after || ''), kind: REAL_SECTION_LABEL[key] || '改动',
        label: String(item.title || '').slice(0, 40), w: 4,
        serverId: item.id, section: key, title: item.title, rationale: item.rationale
      });
    });
    return { sections: sections, changes: changes };
  }

  function startRealAts(j, k, head, resumeId){
    atsOpt = {j:j, k:k, head:head, base:55, baseVer:1, changes:[], acc:{}, saved:null, real:true};
    $('#atsRunner').innerHTML = head + optStageHTML();
    animateOptReal(j, resumeId);
  }

  function animateOptReal(j, resumeId){
    clearTimeout(optTimer);
    var i = 0;
    function tick(){
      var el = $('#os'+i); if(el) el.classList.add('on');
      i++;
      var fill = $('#optFill'); if(fill) fill.style.width = Math.round(i/OPT_STEPS.length*100)+'%';
      if(i < OPT_STEPS.length) optTimer = setTimeout(tick, 400);
    }
    tick();
    LXR.optimizeResume({
      resumeId: Number(resumeId),
      jobId: Number(j.id),
      targetCompany: j.c,
      targetPosition: j.title,
      targetRegion: j.region
    }).then(function(data){
      if(!atsOpt) return;
      clearTimeout(optTimer);
      var mapped = mapRealOptimization(data);
      atsOpt.realData = data;
      atsOpt.resumeData = data.resume_data || {};
      atsOpt.optimizationId = data.optimization_id;
      atsOpt.base = 55;
      atsOpt.sections = mapped.sections;
      atsOpt.changes = mapped.changes;
      atsOpt.acc = {};
      mapped.changes.forEach(function(c){ atsOpt.acc[c.id] = 1; });
      REAL_ATS[atsOpt.k] = {data:data, base:55, sections:mapped.sections, changes:mapped.changes, acc:atsOpt.acc, saved:null};
      lsSet(K_REAL_ATS, REAL_ATS);
      opt.add(atsOpt.k); lsSet(K_OPT, Array.from(opt));
      $('#atsRunner').innerHTML = atsOpt.head + cmpHTML();
      var pil = $('#atsRunner .pil');
      if(pil){ pil.className = 'pil done'; pil.innerHTML = '<i></i>已优化'; }
      renderQueue('ats'); renderJobs();
      if(LXR.refreshCredits) LXR.refreshCredits().then(function(c){ applyCredits(c); });
      toast('优化完成：逐条采纳后可保存这次优化');
    }).catch(function(error){
      clearTimeout(optTimer);
      var isLocal = location.hostname==='localhost' || location.hostname==='127.0.0.1';
      if(isLocal && error.status === 500){
        toast('本地只读：已改用演示优化');
        renderAtsDemo(atsOpt.j, atsOpt.k, atsOpt.head);
        return;
      }
      closeRunner('ats');
      toast('优化失败：' + (error.status ? 'HTTP ' + error.status : (error.message || '请稍后重试')));
    });
  }

  function splitSkillList(text){
    return String(text || '').split(/[,;，；、·|]/).map(function(x){ return x.trim(); }).filter(Boolean);
  }

  function applyAcceptedResume(data){
    var out = JSON.parse(JSON.stringify(data || {}));
    function replaceText(value){
      if(typeof value !== 'string') return value;
      for(var i=0;i<changes.length;i++){
        var c = changes[i];
        if(acc[c.id] || !c.after) continue;
        if(value.indexOf(c.after) > -1) value = value.replace(c.after, c.before || '');
      }
      return value;
    }
    var changes = (atsOpt && atsOpt.changes) || [];
    var acc = (atsOpt && atsOpt.acc) || {};
    changes.forEach(function(c){
      if(acc[c.id] || !c.after) return;
      if(c.section === 'skills'){
        var afterSkills = splitSkillList(c.after), beforeSkills = splitSkillList(c.before);
        var nextSkills = [];
        (out.skills || []).forEach(function(skill){
          var text = String(skill);
          if(afterSkills.indexOf(text) > -1 || text === c.after){
            if(beforeSkills.indexOf(text) < 0){ beforeSkills.forEach(function(x){ if(nextSkills.indexOf(x) < 0) nextSkills.push(x); }); }
            return;
          }
          if(text.indexOf(c.after) > -1){
            text = text.replace(c.after, c.before || '');
            splitSkillList(text).forEach(function(x){ if(nextSkills.indexOf(x) < 0) nextSkills.push(x); });
            return;
          }
          if(nextSkills.indexOf(text) < 0) nextSkills.push(text);
        });
        beforeSkills.forEach(function(x){
          if((out.skills || []).indexOf(x) > -1 && nextSkills.indexOf(x) < 0) nextSkills.push(x);
        });
        out.skills = nextSkills;
        return;
      }
      if(c.section === 'summary'){
        out.summary = replaceText(out.summary);
        return;
      }
      if(c.section === 'experience'){
        (out.experience || []).forEach(function(entry){
          entry.title = replaceText(entry.title);
          entry.company = replaceText(entry.company);
          entry.highlights = (entry.highlights || []).map(replaceText).filter(Boolean);
        });
      } else if(c.section === 'projects'){
        (out.projects || []).forEach(function(entry){
          entry.name = replaceText(entry.name);
          entry.description = replaceText(entry.description);
          entry.highlights = (entry.highlights || []).map(replaceText).filter(Boolean);
        });
      } else if(c.section === 'education'){
        (out.education || []).forEach(function(entry){
          entry.degree = replaceText(entry.degree);
          entry.major = replaceText(entry.major);
        });
      } else if(c.section === 'certifications'){
        out.certifications = (out.certifications || []).map(replaceText).filter(Boolean);
      }
    });
    return out;
  }

  function saveRealOpt(){
    if(!atsOpt || !atsOpt.real || !atsOpt.optimizationId){ toast('没有可保存的优化版本'); return; }
    var items = atsOpt.changes.map(function(c){
      return {
        id: c.serverId, section: c.section, title: c.title || c.label,
        before: c.before, after: c.after, rationale: c.rationale || '',
        status: atsOpt.acc[c.id] ? 'accepted' : 'skipped'
      };
    });
    var reviewData = applyAcceptedResume(atsOpt.resumeData);
    LXR.saveOptimization(atsOpt.optimizationId, reviewData, items).then(function(){
      atsOpt.saved = {auto:true, real:true, name:'优化版本 #' + atsOpt.optimizationId, folder:'', id:null};
      atsOpt.dirty = false;
      if(REAL_ATS[atsOpt.k]){ REAL_ATS[atsOpt.k].saved = atsOpt.saved; REAL_ATS[atsOpt.k].acc = atsOpt.acc; lsSet(K_REAL_ATS, REAL_ATS); }
      $('#atsRunner').innerHTML = atsOpt.head + cmpHTML();
      toast('已保存这次优化');
    }).catch(function(error){
      var isLocal = location.hostname==='localhost' || location.hostname==='127.0.0.1';
      if(isLocal && error.status === 500){ toast('本地只读：无法保存到服务端'); }
      else toast('保存失败，请重试');
    });
  }

  function autoArchiveAts(){
    if(!atsOpt || atsOpt.saved) return;
    var st = atsOpt, j = st.j, ver = nextResVer(st.k), lr = lastRun('ats', st.k);
    var id = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2,5);
    var accMap = {}; st.changes.forEach(function(c){ if(st.acc[c.id]) accMap[c.id] = 1; });
    var sc = optScore(), n = optAccepted(), hit = Math.round(sc/100*(lr ? lr.total : 25));
    resData.items.unshift({
      id:id, name:atsAutoName(j, ver), folder:resData.folders[0].id, ver:'第 '+ver+' 版', vnum:ver,
      size:'216 KB', upd:'今天', score:sc, jobKey:st.k, job:j.title, company:j.c,
      accept:n+'/'+st.changes.length, ats:true, auto:true, acc:accMap
    });
    resCur = id; saveRes(); lsSet(K_RES_CUR, resCur);
    if(lr){ lr.resId = id; lr.score = sc; lr.hit = hit; lr.accMap = accMap; persist('ats'); }
    st.saved = {id:id, name:resData.items[0].name, folder:resData.items[0].folder, auto:true};
    st.orig = {score:sc, hit:hit, acc:(function(){ var m={}; st.changes.forEach(function(c){ m[c.id] = st.acc[c.id] ? 1 : 0; }); return m; })()};
    st.dirty = false;
    if(typeof renderRes === 'function') renderRes();
  }

  function ensureAtsDone(k, base){
    var q = qItemOf('ats',k);
    if(q && q.s==='done' && q.h && q.h.length) return lastRun('ats',k);
    if(!q){ q = {k:k, s:'done', t:Date.now()}; QUE.ats.push(q); } else { q.s='done'; }
    var run = pushRun('ats',k);
    run.score = base;
    run.baseScore = base;
    run.hit = Math.round(base/100*run.total);
    run.ver = '简历第 '+run.n+' 版';
    opt.add(k); lsSet(K_OPT, Array.from(opt));
    persist('ats');
    return run;
  }

  function cvLineLeft(c, t){
    return '<div class="cvline old"><b class="cnum">'+(c.id+1)+'</b><span>'+esc(t)+'</span></div>';
  }
  function cvLineRight(c, t, on){
    var txt = on ? c.after : (t || '（不新增这一行）');
    return '<div class="cvline mod'+(on?'':' skip')+'">'
      + '<b class="cnum">'+(c.id+1)+'</b>'
      + '<div class="cvtext"><span class="cvnew">'+esc(txt)+'</span>'
      +   '<span class="cvkind">'+c.kind+' · '+esc(c.label)+(on?'':' · 已跳过')+'</span></div>'
      + '<button class="cvtog'+(on?' on':'')+'" data-cvh="'+c.id+'" aria-pressed="'+(on?'true':'false')+'">'+(on?'采纳':'跳过')+'</button>'
      + '</div>';
  }

  function cmpHTML(){
    var st = atsOpt, j = st.j, secs = (st.sections && st.sections.length) ? st.sections : resumeBase(j);
    var map = {};
    st.changes.forEach(function(c){ if(!c.add) map[c.sec+'|'+c.line] = c; });
    var left = '', right = '';
    secs.forEach(function(sec, si){
      var lh = '<div class="cvsec"><div class="cvh">'+esc(sec.h)+'</div>';
      left += lh; right += lh;
      sec.lines.forEach(function(t, li){
        var c = map[si+'|'+li];
        left += c ? cvLineLeft(c, t) : '<div class="cvline">'+esc(t)+'</div>';
        right += c ? cvLineRight(c, t, st.acc[c.id]) : '<div class="cvline">'+esc(t)+'</div>';
      });
      st.changes.forEach(function(c){
        if(c.add && c.sec===si){
          left += '<div class="cvline" style="height:2px"></div>';
          right += cvLineRight(c, '', st.acc[c.id]);
        }
      });
      left += '</div>'; right += '</div>';
    });
    var sc = optScore(), hit = Math.round(sc/100*25), n = st.changes.length, acc = optAccepted();
    var saveArea;
    if(st.real){
      saveArea = st.saved
        ? '<div class="savedbar"><b>已保存这次优化</b><span>服务端已记录采纳结果（'+acc+'/'+n+' 处）</span>'
          + '<div class="cmpbtns"><button class="btn-ghost" data-back="ats">返回列表</button>'
          + '<button class="btn-lime" data-cvsave>再次保存</button></div></div>'
        : '<div class="cmpacts"><div class="cmpnote">勾「跳过」的改动会还原成原文；确认后保存，服务端会记录这次采纳结果。</div>'
          + '<div class="cmpbtns">'
          + '<button class="btn-ghost" data-cvdiscard>放弃，保留原简历</button>'
          + '<button class="btn-lime" data-cvsave>保存这次优化</button></div></div>';
    } else {
      saveArea = st.saved
        ? '<div class="savedbar"><b>'+(st.saved.auto ? '已自动存入简历管理' : '已保存')+'</b><span>「'+esc(st.saved.name)+'」已存到「'+esc(resFolderName(st.saved.folder))+'」，并设为 ATS 使用中'
          + (st.dirty ? ' · 这次调整还没保存' : '') + '</span>'
          + '<div class="cmpbtns">'+(st.saved.id ? '<button class="btn-ghost" data-pv="'+st.saved.id+'">预览这份</button>' : '')
          + '<button class="btn-ghost" data-back="ats">返回列表</button>'
          + '<button class="btn-lime" data-cvsave>保存为新版本</button></div></div>'
        : '<div class="cmpacts"><div class="cmpnote">勾「跳过」的改动会还原成原文，匹配度同步回退；确认后保存，会生成一份新简历放进「简历管理」。</div>'
          + '<div class="cmpbtns">'
          + '<button class="btn-ghost" data-cvdiscard>放弃，保留原简历</button>'
          + '<button class="btn-lime" data-cvsave>保存为新简历</button></div></div>';
    }
    return '<div class="cmpbar">'
      + '<div class="cmpscore"><span>优化前</span><b>'+st.base+'%</b></div>'
      + '<div class="cmparrow">→</div>'
      + '<div class="cmpscore now"><span>优化后</span><b>'+sc+'%</b></div>'
      + '<div class="cmpstat">采纳 <b>'+acc+'</b>/'+n+' 处改动 · 关键词命中 <b>'+hit+'</b>/25</div>'
      + '</div>'
      + '<div class="cmp">'
      + '<div class="paper"><div class="ph"><span class="t">优化前 · 简历第 '+st.baseVer+' 版</span><span class="n">原文</span></div><div class="pbody">'+left+'</div></div>'
      + '<div class="paper after"><div class="ph"><span class="t">优化后 · '+(st.saved?'已归档':'待确认')+'</span><span class="n">荧光黄 = 改动</span></div><div class="pbody">'+right+'</div></div>'
      + '</div>'
      + saveArea;
  }

  function syncAtsRun(){
    if(!atsOpt) return;
    if(atsOpt.saved){ atsOpt.dirty = true; return; }   /* 已保存过：改动先留在界面上 */
    var r = lastRun('ats', atsOpt.k); if(!r) return;
    var sc = optScore();
    r.score = sc; r.hit = Math.round(sc/100*r.total);
    r.accMap = {};
    atsOpt.changes.forEach(function(c){ if(atsOpt.acc[c.id]) r.accMap[c.id] = 1; });
    persist('ats');
  }

  /* 离开时：有未保存改动就提醒；不保存则把记录恢复成上一版 */
  var dvCtx = null;
  function optAccCount(map){ var n=0; for(var k in map){ if(map[k]) n++; } return n; }
  function openDirty(){
    if(!atsOpt) return;
    var o = atsOpt.orig || {}, j = atsOpt.j;
    dvCtx = {k:atsOpt.k};
    $('#dvTile').textContent = j.i;
    $('#dvJob').textContent = j.title;
    $('#dvMeta').textContent = j.c + ' · ' + j.city;
    var nowAcc = optAccepted(), nowSc = optScore();
    $('#dvNote').textContent = '现在采纳 ' + nowAcc + '/' + atsOpt.changes.length + ' 处，匹配 ' + nowSc + '%。'
      + '不保存返回列表会恢复上一版：采纳 ' + optAccCount(o.acc||{}) + '/' + atsOpt.changes.length + ' 处，匹配 ' + o.score + '%。';
    $('#dvMask').classList.add('on');
  }
  function closeDirty(){ $('#dvMask').classList.remove('on'); dvCtx = null; }
  function keepOrigOpt(){
    var st = atsOpt; if(!st) return;
    var r = lastRun('ats', st.k);
    if(r && st.orig){
      r.score = st.orig.score; r.hit = st.orig.hit;
      r.accMap = {}; st.changes.forEach(function(c){ if(st.orig.acc[c.id]) r.accMap[c.id] = 1; });
      persist('ats');
    }
    if(st.saved && st.saved.id && st.orig){
      var it = resById(st.saved.id);
      if(it){
        it.score = st.orig.score;
        it.accept = optAccCount(st.orig.acc)+'/'+st.changes.length;
        it.acc = {}; st.changes.forEach(function(c){ if(st.orig.acc[c.id]) it.acc[c.id] = 1; });
        saveRes();
        if(typeof renderRes === 'function') renderRes();
      }
    }
    closeDirty();
    closeRunner('ats'); renderJobs();
    toast('已恢复上一版：采纳 ' + optAccCount(st.orig?st.orig.acc:{}) + ' 处，匹配 ' + (st.orig?st.orig.score:'-') + '%');
  }
  function requestExit(type){
    if(type==='ats' && atsOpt && atsOpt.saved && atsOpt.dirty){ openDirty(); return; }
    closeRunner(type);
  }
  function toggleChange(id){
    if(!atsOpt) return;
    atsOpt.acc[id] = atsOpt.acc[id] ? 0 : 1;
    if(atsOpt.real && REAL_ATS[atsOpt.k]){ REAL_ATS[atsOpt.k].acc = atsOpt.acc; lsSet(K_REAL_ATS, REAL_ATS); }
    if(atsOpt.saved) atsOpt.dirty = true;
    syncAtsRun();
    $('#atsRunner').innerHTML = atsOpt.head + cmpHTML();
    renderJobs();
  }
  function discardOpt(){
    if(!atsOpt) return;
    var lv = atsOpt.base;
    atsOpt.changes.forEach(function(c){ atsOpt.acc[c.id] = 0; });
    if(atsOpt.real && REAL_ATS[atsOpt.k]){ REAL_ATS[atsOpt.k].acc = atsOpt.acc; lsSet(K_REAL_ATS, REAL_ATS); }
    syncAtsRun();
    closeRunner('ats'); go('ats'); renderJobs();
    toast('已保留原简历，这次记 '+lv+'%，没有生成新版本');
  }

  function startOpt(k){
    if(offJobs.has(k)){ toast('该岗位已下线，不能再做 ATS 优化'); return false; }
    var realRun = !!(realResumeId() && window.LXR && LXR.optimizeResume);
    if(!realRun && !spendPoints('ats',k)) return false;
    var q = qItemOf('ats',k);
    if(!q){ q = {k:k, s:'run', t:Date.now()}; QUE.ats.push(q); } else { q.s='run'; }
    persist('ats'); renderJobs();
    go('ats'); openRunner('ats',k);
    return true;
  }

  function renderSvFold(){
    var box = $('#svFold'); if(!box) return;
    box.innerHTML = resData.folders.map(function(f){
      return '<button class="fchip'+(svFolder===f.id?' on':'')+'" data-svf="'+f.id+'">'+esc(f.name)+'</button>';
    }).join('');
  }
  function openResSave(){
    if(!atsOpt) return;
    var ver = nextResVer(atsOpt.k);
    svFolder = resData.folders[0].id;
    $('#svName').value = atsAutoName(atsOpt.j, ver);
    renderSvFold();
    $('#svNote').textContent = '匹配度 '+optScore()+'% · 采纳 '+optAccepted()+'/'+atsOpt.changes.length+' 处改动 · 保存后会设为 ATS 使用中';
    $('#svMask').classList.add('on');
    setTimeout(function(){ var n=$('#svName'); if(n){ n.focus(); n.select(); } }, 60);
  }
  function closeSv(){ $('#svMask').classList.remove('on'); }
  function doResSave(){
    if(!atsOpt) return;
    var name = $('#svName').value.trim() || 'Resume.pdf';
    var folder = svFolder || resData.folders[0].id;
    var ver = nextResVer(atsOpt.k);
    var id = 'r'+Date.now();
    resData.items.unshift({
      id:id, name:name, folder:folder, ver:'第 '+ver+' 版', vnum:ver, size:'216 KB', upd:'今天',
      score:optScore(), jobKey:atsOpt.k, job:atsOpt.j.title, company:atsOpt.j.c, ats:true,
      accept:optAccepted()+'/'+atsOpt.changes.length,
      acc:(function(){ var m={}; atsOpt.changes.forEach(function(c){ if(atsOpt.acc[c.id]) m[c.id]=1; }); return m; })()
    });
    resCur = id; saveRes(); lsSet(K_RES_CUR, resCur);
    var lr = lastRun('ats', atsOpt.k);
    if(lr){
      lr.resId = id; lr.score = optScore(); lr.hit = Math.round(lr.score/100*lr.total);
      lr.accMap = {}; atsOpt.changes.forEach(function(c){ if(atsOpt.acc[c.id]) lr.accMap[c.id] = 1; });
      persist('ats');
    }
    closeSv();
    atsOpt.saved = {id:id, name:name, folder:folder};
    atsOpt.orig = {score:optScore(), hit:Math.round(optScore()/100*(lastRun('ats',atsOpt.k) ? lastRun('ats',atsOpt.k).total : 25)), acc:(function(){ var m={}; atsOpt.changes.forEach(function(c){ m[c.id]=atsOpt.acc[c.id] ? 1 : 0; }); return m; })()};
    atsOpt.dirty = false;
    $('#atsRunner').innerHTML = atsOpt.head + cmpHTML();
    if(typeof renderRes === 'function') renderRes();
    toast('已保存「'+name+'」到「'+resFolderName(folder)+'」，ATS 会用这一版');
  }

  function openRunner(type,k){
    runCtx[type]=k;
    var j = findJob(k); if(!j) return;
    var box = $(type==='ats'?'#atsRunner':'#mockRunner');
    var listBox = $(type==='ats'?'#atsBox':'#mockBox');

    var head = '<div class="rhead">'
      + '<button class="back" data-back="'+type+'">'
      + '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m13 5-7 7 7 7"/></svg>'
      + '返回列表</button>'
      + (isDone(type,k)
          ? '<span class="pil done"><i></i>'+(type==='ats'?'已优化':'已模拟')+'</span>'
          : '<span class="pil run"><i></i>'+(type==='ats'?'优化中':'出题中')+'</span>') + '</div>'
      + '<div class="rtop"><div class="tile">'+esc(j.i)+'</div><div>'
      + '<h2>'+esc(j.title)+'</h2>'
      + '<p>'+esc(j.c)+' · '+esc(j.city)+' · '+esc(j.level)+' · '+esc(j.payText)+'</p></div></div>';

    if(type==='ats'){
      renderAts(j,k,head);
    } else {
      box.innerHTML = head
        + '<div class="meter"><div class="mrow"><span>模拟前预览 · 6 个环节</span>'
        + '<b class="num" style="font-size:17px">25 分钟 · 6 道题</b></div></div>'
        + '<div class="useres">'
        +   '<button class="swpill'+(useAts(k)?' on':'')+'" data-mockres="'+esc(key(j))+'" aria-pressed="'+(useAts(k)?'true':'false')+'">'
        +     '<span class="sw"><i></i></span>使用 ATS 优化版简历</button>'
        +   '<span class="useres-note">'+esc(mresNote(k))+'</span>'
        +   (atsVer(k) ? '' : '<button class="useres-cta" data-goats="'+esc(key(j))+'">先去做 ATS 优化 →</button>')
        +   '</div>'
        + dnaHTML(j)
        + '<div class="ractions">'
        + (offJobs.has(key(j))
            ? '<span class="offnote">该岗位已下线，这里只能查看历史结果</span>'
            : '<button class="btn-dark" data-mockstart="'+type+'" data-k="'+esc(key(j))+'">'+IC.play+'开始模拟面试（25 分钟）</button>'
              + '<button class="btn-ghost" data-redo="'+type+'" data-k="'+esc(key(j))+'">重新模拟</button>'
              + (realResumeId() && window.LXR && LXR.interviewChat
                  ? '<button class="btn-ghost ri-entry" data-ristart="'+esc(key(j))+'">真实 AI 面试（2 题 · 文字作答）</button>'
                  : ''))
        + '</div>'
    }
    box.hidden = false;
    listBox.hidden = true;
  }

  function closeRunner(type){
    runCtx[type]=null;
    if(type==='ats'){ atsOpt = null; clearTimeout(optTimer); }
    $(type==='ats'?'#atsRunner':'#mockRunner').hidden = true;
    $(type==='ats'?'#atsBox':'#mockBox').hidden = false;
    renderQueue(type);
  }

  /* ==================================================== 模拟面试（视频 / 语音） */
  var sim = null, simTimer = null, simLastK = null, simStream = null, simRec = null;

  function simTimeText(){
    var left = Math.max(0, 25*60 - (sim?sim.used:0));
    var m = Math.floor(left/60), ss = left%60;
    return (m<10?'0':'')+m+':'+(ss<10?'0':'')+ss;
  }
  function renderSimTime(){ var el=$('#simTime'); if(el) el.textContent = simTimeText(); }

  function stopTalk(){
    try{ if(window.speechSynthesis) speechSynthesis.cancel(); }catch(e){}
    var w=$('#simWave'); if(w) w.classList.remove('on');
  }
  function say(text){
    try{
      if(!window.speechSynthesis) return;
      stopTalk();
      var u = new SpeechSynthesisUtterance(text);
      u.lang = 'zh-CN'; u.rate = .96; u.pitch = 1;
      u.onstart = function(){ $('#simWave').classList.add('on'); $('#simState').textContent = '正在提问'; };
      u.onend = function(){ $('#simWave').classList.remove('on'); $('#simState').textContent = '等你的回答'; };
      speechSynthesis.speak(u);
    }catch(e){}
  }

  function stopRec(){
    if(simRec){ try{ simRec.stop(); }catch(e){} simRec = null; }
    if(sim) sim.mic = false;
    var b = $('#simMic'); if(b){ b.classList.remove('on'); $('#simMicTxt').textContent = '重新回答'; }
    var st = $('#simState'); if(st){ st.textContent = ($('#simFallback') && !$('#simFallback').hidden) ? '改用文字作答' : '等你的回答'; }
  }

  function showFallback(){
    var fb = $('#simFallback');
    if(!fb || !fb.hidden) return;
    fb.hidden = false;
    var st = $('#simState'); if(st) st.textContent = '改用文字作答';
    var t = $('#simText'); if(t){ t.value = sim ? (sim.ans[sim.i]||'') : ''; t.focus(); }
  }

  function startRec(){
    if(!sim) return;
    stopTalk();
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if(!SR){ toast('当前浏览器不支持语音识别，已切到打字模式'); showFallback(); return; }
    try{
      simRec = new SR();
      simRec.lang = 'zh-CN'; simRec.continuous = true; simRec.interimResults = true;
      var base = sim.ans[sim.i] || '';
      simRec.onresult = function(ev){
        var txt = '';
        for(var i=ev.resultIndex;i<ev.results.length;i++){ txt += ev.results[i][0].transcript; }
        sim.ans[sim.i] = (base ? base + ' ' : '') + txt;
        var cap = $('#simMyCap');
        if(cap){ cap.textContent = sim.ans[sim.i] || '正在听…'; cap.classList.add('live'); }
      };
      simRec.onerror = function(){ toast('麦克风没起来，可以先打字作答'); stopRec(); showFallback(); };
      simRec.start();
      sim.mic = true;
      $('#simMic').classList.add('on'); $('#simMicTxt').textContent = '结束回答';
      $('#simState').textContent = '正在听你回答';
    }catch(err){ showFallback(); }
  }

  function startCam(){
    if(!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){ toast('本机不支持摄像头'); return; }
    navigator.mediaDevices.getUserMedia({video:{width:960,height:720},audio:false}).then(function(st){
      simStream = st;
      var v = $('#simCam'); v.srcObject = st; v.style.display = 'block';
      var e = $('#simCamEmpty'); if(e) e.hidden = true;
    }).catch(function(){ toast('摄像头没授权，可在浏览器里允许后重试'); });
  }

  function renderSim(){
    var j = sim.j, item = sim.qs[sim.i];
    $('#simAva').textContent = j.i;
    $('#simTitle').textContent = j.title;
    $('#simSub').textContent = j.c+' · '+j.city+' · 第 '+((lastRun('mock',sim.k)||{n:0}).n+1)+' 轮';
    $('#simSec').textContent = '环节 '+(sim.i+1)+' / '+sim.qs.length+' · '+item.sec;
    $('#simCap').textContent = item.q;
    var capEl = $('#simMyCap');
    capEl.textContent = sim.ans[sim.i] || '点击下面的麦克风开始回答';
    capEl.classList.toggle('live', !!sim.ans[sim.i]);
    $('#simNext').textContent = sim.i===sim.qs.length-1 ? '结束本轮' : '下一题';
    var b = $('#simMic'); b.classList.remove('on');
    $('#simMicTxt').textContent = sim.ans[sim.i] ? '继续回答' : '开始回答';
    $('#simLiveTxt').textContent = '模拟面试中 · '+item.sec;
    $('#simDots').innerHTML = sim.qs.map(function(x,ix){
      return '<i class="'+(ix<sim.i?'on':ix===sim.i?'now':'')+'"></i>';
    }).join('');
    renderSimTime();
    say(item.q);
  }

  function goAtsFor(k){
    closeGuard();
    if(!isDone('ats', k)){ if(!markDone('ats', k)) return; }
    go('ats'); openRunner('ats', k); renderJobs();
    toast('已按这个岗位做 ATS 优化，回到 AI Mock 就能用优化版出题');
  }

  function openSim(k){
    var j = findJob(k); if(!j) return;
    simLastK = k;
    var av = atsVer(k), on = useAts(k) && av;
    sim = {k:k, j:j, qs:mockQs(j,k,on,av), i:0, ans:[], used:0, done:false, mic:false};
    $('#sim').hidden = false;
    $('#simRes').hidden = true;
    $('#simBody').style.display = '';
    var fb = $('#simFallback'); if(fb) fb.hidden = true;
    var bot = document.querySelector('.simbot'); if(bot) bot.style.display = '';
    document.body.style.overflow = 'hidden';
    if(simTimer) clearInterval(simTimer);
    simTimer = setInterval(function(){
      if(!sim || sim.done) return;
      sim.used++;
      renderSimTime();
      if(sim.used >= 25*60) finishSim();
    }, 1000);
    renderSim();
    setTimeout(startCam, 400);
  }

  function simStep(dir){
    if(!sim || sim.done) return;
    stopRec();
    var fb = $('#simFallback');
    if(fb && !fb.hidden){ var t=$('#simText'); if(t) sim.ans[sim.i] = t.value.trim(); }
    if(dir>0 && sim.i===sim.qs.length-1){ finishSim(); return; }
    sim.i = Math.max(0, Math.min(sim.qs.length-1, sim.i+dir));
    if(fb) fb.hidden = true;
    renderSim();
  }

  var MOCK_W = [10,25,25,20,12,8];

  /* 按回答文本打一个可解释的分：长度、结构、量化、关键词、口头语 */
  function scoreAns(text, kws){
    var t = (text||'').trim();
    if(!t) return {score:0, len:0, hit:0};
    var len = t.replace(/\s/g,'').length;
    var n = 34;
    if(len >= 20) n += 14;
    if(len >= 60) n += 12;
    if(len >= 120) n += 8;
    if(/[0-9]|百分|倍|小时|天|万|千|人|ms|秒|分钟/.test(t)) n += 10;
    if(/结论|先说|第一|因为|所以|结果|最后|复盘|坑|取舍|优先/.test(t)) n += 10;
    var hit = 0;
    for(var i=0;i<kws.length;i++){ if(t.indexOf(kws[i])>=0) hit++; }
    if(hit) n += Math.min(8, hit*4);
    if(/(嗯|然后呢|就是|那个|其实吧)/.test(t)) n -= 6;
    if(len < 12) n -= 10;
    return {score: Math.max(30, Math.min(96, Math.round(n))), len: len, hit: hit};
  }

  function dimNote(sec, sc, a){
    if(!a) return '没有作答，这一环节算缺口';
    if(sec==='自我介绍') return sc>=80 ? '结论先行，长度合适' : '偏长或偏散，先给一句结论';
    if(sec==='项目深挖') return sc>=80 ? '目标—做法—结果都交代了' : '缺指标和「差在哪」，面试官会继续追';
    if(sec==='技术追问') return sc>=80 ? '讲到了真实场景和坑' : '停在名词层面，没有使用场景';
    if(sec==='场景推演') return sc>=85 ? '有明确的排序依据' : sc>=68 ? '有排序，但依据偏软' : '没说清为什么先做这个';
    if(sec==='行为面') return sc>=80 ? '例子具体，能扛追问' : '例子太泛，缺具体冲突和结果';
    return sc>=72 ? '反问有信息量' : '反问太笼统，没问出岗位约束';
  }

  function finishSim(){
    if(!sim || sim.done) return;
    sim.done = true;
    stopRec(); stopTalk();
    if(simTimer){ clearInterval(simTimer); simTimer = null; }

    var j = sim.j, qs = sim.qs, answers = sim.ans;
    var kws = ATS_KW.filter(function(w){
      return answers.some(function(a){ return (a||'').indexOf(w) >= 0; });
    }).slice(0, 6);
    var dims = [], total = 0, i;
    for(i=0;i<qs.length;i++){
      var r = scoreAns(answers[i], ATS_KW);
      dims.push({sec:qs[i].sec, score:r.score, len:r.len, hit:r.hit, note:dimNote(qs[i].sec, r.score, answers[i])});
      total += r.score * MOCK_W[i];
    }
    total = Math.round(total / 100);

    var ok = markDone('mock', sim.k);
    var hist = (qItemOf('mock', sim.k)||{}).h || [];
    var run = hist[hist.length-1];
    if(ok && run){
      run.score = total;
      run.hit = Math.round(total/100*run.total);
      run.dims = dims;
      run.kws = kws;
      lsSet(K_MOCK, QUE.mock);
    }
    var last = run || {score:total, n:1, res:'原始简历'};
    var prev = hist.length > 1 ? hist[hist.length-2] : null;
    var used = sim.used, uTxt = used<60 ? used+' 秒' : Math.floor(used/60)+' 分 '+(used%60)+' 秒';
    var date = new Date();
    var dateStr = (date.getMonth()+1)+' 月 '+date.getDate()+' 日';

    /* 先把「生成报告」状态露出来 */
    $('#simRes').hidden = false;
    var rc = $('#repCalc'), rb = $('#repBody');
    if(rc) rc.hidden = false;
    if(rb) rb.hidden = true;
    $('#simBody').style.display = 'none';
    var bot = document.querySelector('.simbot'); if(bot) bot.style.display = 'none';
    var fb = $('#simFallback'); if(fb) fb.hidden = true;
    $('#simLiveTxt').textContent = '模拟已结束';

    renderQueue('mock');

    setTimeout(function(){
      if(rc) rc.hidden = true;
      if(rb) rb.hidden = false;

      $('#repTitle').textContent = j.title;
      $('#repSub').textContent = j.c+' · '+j.city+' · 第 '+last.n+' 轮 · '+dateStr;
      $('#simScore').textContent = total;
      $('#simDelta').textContent = prev
        ? '上次 '+prev.score+' 分 → 本轮 '+total+' 分 '+(total-prev.score>0?'+':(total-prev.score<0?'':'±'))+(total-prev.score!==0?(total-prev.score):0)
        : '首次模拟';
      $('#simResNote').textContent = '按'+(last.cal==='ats'?' ATS 优化版口径':'原始简历口径')
        +'评分：6 个环节按 10/25/25/20/12/8 的权重加权，'+ (ok?'已记入记录。':'积分不足，未记入记录。');
      $('#repMeta').innerHTML =
          '<div><span>用时</span><b>'+uTxt+'</b></div>'
        + '<div><span>环节</span><b>'+qs.length+' / '+qs.length+'</b></div>'
        + '<div><span>简历版本</span><b>'+(last.res||'原始简历')+'</b></div>'
        + '<div><span>建议</span><b>'+(total>=85?'可以投递':total>=70?'再练 1 轮':'先补项目细节')+'</b></div>';

      $('#simDims').innerHTML = dims.map(function(d,ix){
        return '<div class="repdim">'
          + '<span class="dix">'+('0'+(ix+1)).slice(-2)+'</span>'
          + '<b>'+esc(d.sec)+'</b>'
          + '<span class="dimnote">'+esc(d.note)+'</span>'
          + '<span class="sc">'+d.score+'</span>'
          + '</div>'
          + '<div class="repdim" style="padding-top:0;border-bottom:1px solid var(--line-soft)"><span></span>'
          + '<span class="repbar" style="grid-column:2/5"><i style="width:'+d.score+'%"></i></span></div>';
      }).join('');

      var kwShow = kws.length ? kws : ['未命中 JD 关键词'];
      $('#simKws').innerHTML = kwShow.map(function(w){ return '<span class="rchip">'+esc(w)+'</span>'; }).join('');
      var gaps = ATS_KW.filter(function(w){ return kws.indexOf(w) < 0; }).slice(0,4);
      $('#simGaps').textContent = kws.length
        ? '缺口：'+gaps.join('、')+' 没在回答里出现过，下一轮可以主动带出来。'
        : '整轮没提到 JD 里的关键词，先把岗位关键词背下来再练。';

      var weak = dims.slice().sort(function(a,b){ return a.score-b.score; })[0];
      var strong = dims.slice().sort(function(a,b){ return b.score-a.score; })[0];
      $('#simSummary').textContent = '6 个环节加权后 '+total+' 分。最好的是「'+strong.sec+'」（'+strong.score
        +' 分），最弱的是「'+weak.sec+'」（'+weak.score+' 分）。'
        + (total>=85 ? '整体已经能进真实面试，下一轮重点练被追问时的抗压。'
          : total>=70 ? '基本盘有了，下一轮先把「'+weak.sec+'」补齐：多给一个具体例子和数字。'
          : '内容还偏空，建议先按大纲把每个环节写一版要点，再回来练。');

      $('#simQlist').innerHTML = qs.map(function(q,ix){
        var d = dims[ix], a = (answers[ix]||'').trim();
        return '<div class="qrev">'
          + '<h5><span>'+('0'+(ix+1)).slice(-2)+' · '+esc(q.sec)+'</span><b>'+d.score+' 分</b></h5>'
          + '<p class="qq">'+esc(q.q)+'</p>'
          + '<div class="qab"><span class="qlab">你的回答</span>'
          + '<p class="qa'+(a ? '' : ' empty')+'">'+(a ? esc(a.length>220 ? a.slice(0,220)+'…' : a) : '这一题没有作答')+'</p></div>'
          + '<p class="qn2"><span class="qlab">点评</span> '+esc(d.note)+'</p>'
          + '</div>';
      }).join('');

      $('#simRes').scrollTop = 0;
    }, 1100);
  }

  function closeSim(){
    if(simTimer){ clearInterval(simTimer); simTimer = null; }
    stopRec(); stopTalk();
    if(simStream){ try{ simStream.getTracks().forEach(function(t){ t.stop(); }); }catch(e){} simStream = null; }
    var v = $('#simCam'); if(v){ v.srcObject = null; v.style.display = 'none'; }
    var e = $('#simCamEmpty'); if(e) e.hidden = false;
    $('#sim').hidden = true;
    document.body.style.overflow = '';
    sim = null;
    renderQueue('mock');
  }

  /* ==================================================== 真实 AI 面试（SSE 流式，2 题文字作答）
     和上面的 25 分钟演示模拟完全分开：独立弹窗、独立会话，演示模拟的行为没有改动。 */
  var ri = null, riSeq = 0;
  var RI_ROUNDS = 1;

  function riAlive(run){ return !!ri && !!run && ri.id === run.id && !run.closed; }

  function riRand(){
    return 'web-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  }

  function riIsLocal(){
    return location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  }

  function riPill(text, tone){
    var el = $('#riPill'); if(!el) return;
    el.textContent = text;
    el.className = 'ripill' + (tone ? ' ' + tone : '');
  }

  function riStatus(text, tone){
    var el = $('#riStatus'); if(!el) return;
    el.textContent = text;
    el.className = 'ristatus' + (tone ? ' ' + tone : '');
  }

  function riHint(text){
    var el = $('#riHint'); if(el) el.textContent = text;
  }

  function riQuestion(text){
    var el = $('#riQ'); if(el) el.textContent = text || '正在联系面试官…';
  }

  function riScroll(){
    var box = $('#riChat');
    if(box) box.scrollTop = box.scrollHeight;
  }

  // 服务端文本一律走 textContent，不拼 HTML。
  function riMsg(role, text, who){
    var box = $('#riChat'); if(!box) return null;
    var el = document.createElement('div');
    el.className = 'ribubble ' + role;
    var label = document.createElement('span');
    label.className = 'riwho';
    label.textContent = who || (role === 'ai' ? '面试官' : role === 'me' ? '你' : '系统');
    var p = document.createElement('p');
    p.textContent = text || '';
    el.appendChild(label);
    el.appendChild(p);
    box.appendChild(el);
    riScroll();
    return p;
  }

  function riSync(){
    if(!ri) return;
    var run = ri;
    var canAnswer = !!(run.ready && !run.busy && !run.ended && !run.completed && !run.summaryRequested && run.sessionId);
    var send = $('#riSend'), text = $('#riText'), end = $('#riEnd');
    if(send) send.disabled = !canAnswer;
    if(text) text.disabled = !canAnswer;
    if(end) end.disabled = !run.sessionId || run.ended || run.summaryRequested;
    if(canAnswer){
      var box = $('#riText');
      if(box && document.activeElement !== box) box.focus();
    }
  }

  function riErrorText(error){
    var status = error && error.status;
    var raw = (error && error.message) || '';
    var local = riIsLocal();
    if(status === 402) return '积分不足：真实 AI 面试暂不可用，可以继续用 25 分钟演示模拟';
    if(status === 403) return local ? '本地只读：真实 AI 面试暂不可用（HTTP 403），可以继续用 25 分钟演示模拟'
                                    : '当前账号没有真实面试权限';
    if(status === 409) return raw || '面试进度已变化，请刷新后重新开始';
    if(status === 429) return '请求太频繁，等一会儿再试';
    if(status === 500 || status === 502 || status === 503) {
      return local ? '本地只读：真实 AI 面试暂不可用（HTTP ' + status + '），可以继续用 25 分钟演示模拟'
                   : '真实面试服务暂时不可用（HTTP ' + status + '）';
    }
    if(status) return '真实面试请求失败（HTTP ' + status + '）' + (raw ? '：' + raw : '');
    return raw || '网络中断，请稍后重试';
  }

  function riHardFail(error){
    var status = error && error.status;
    return status === 402 || status === 403 || status === 500 || status === 502 || status === 503;
  }

  function openRealInterview(k){
    var j = findJob(k);
    if(!j){ toast('找不到这个岗位，刷新后再试'); return; }
    var resumeId = realResumeId();
    if(!resumeId){ toast('真实 AI 面试需要一份已解析的真实简历'); return; }
    if(!window.LXR || !LXR.interviewChat){ toast('真实面试接口还没加载，刷新后再试'); return; }
    if(ri) closeRealInterview();

    var runId = (riSeq += 1);
    var run = {
      id: runId, j: j, k: k, resumeId: Number(resumeId), jobId: Number(j.id) || 0,
      sessionId: null, revision: 0, ready: false, busy: false, ended: false,
      completed: false, summaryRequested: false, closed: false, reportDone: false,
      kind: 'open', qText: '', streamP: null, aborts: []
    };
    ri = run;

    var tile = $('#riTile'); if(tile) tile.textContent = j.i || '?';
    var title = $('#riTitle'); if(title) title.textContent = j.title || '未命名岗位';
    var sub = $('#riSub'); if(sub) sub.textContent = (j.c || '') + (j.city ? ' · ' + j.city : '');
    var chat = $('#riChat'); if(chat) chat.innerHTML = '';
    var text = $('#riText'); if(text){ text.value = ''; text.disabled = true; }
    var rep = $('#riRep'); if(rep){ rep.hidden = true; rep.innerHTML = ''; }
    var dlg = $('#riDlg'); if(dlg) dlg.classList.remove('reported');
    var sess = $('#riSession'); if(sess) sess.textContent = '会话未建立';

    riQuestion('正在联系面试官…');
    riPill('连接中', '');
    riStatus('正在建立面试会话…');
    riHint('等面试官把问题说完…');
    riSync();
    $('#riMask').classList.add('on');
    document.body.style.overflow = 'hidden';

    riMsg('sys', '已按「' + (j.title || '这个岗位') + '」和你的真实简历发起面试，共 ' + RI_ROUNDS + ' 轮 · 文字作答。');
    riStartChat(run, 'open', {
      sessionId: null,
      inputSource: 'system',
      jobId: run.jobId,
      resumeId: run.resumeId,
      language: 'zh',
      mode: 'single',
      totalRounds: RI_ROUNDS,
      targetCompany: j.c || '',
      practiceMode: 'fresh',
      evaluationMode: 'dual'
    });
  }

  function closeRealInterview(){
    if(!ri) return;
    var run = ri;
    ri = null;
    run.closed = true;
    (run.aborts || []).forEach(function(ctrl){ try{ ctrl.abort(); }catch(e){} });
    var mask = $('#riMask'); if(mask) mask.classList.remove('on');
    var dlg = $('#riDlg'); if(dlg) dlg.classList.remove('reported');
    var rep = $('#riRep'); if(rep){ rep.hidden = true; rep.innerHTML = ''; }
    document.body.style.overflow = '';
  }

  function riStartChat(run, kind, payload){
    if(!riAlive(run)) return;
    run.busy = true;
    run.ready = false;
    run.kind = kind;
    riSync();
    var ctrl = null;
    try { ctrl = new AbortController(); run.aborts.push(ctrl); } catch(e) { ctrl = null; }
    if(kind === 'open'){
      riPill('开场', '');
      riStatus('面试官正在准备第一个问题…');
    } else if(kind === 'end'){
      riPill('收尾', '');
      riStatus('正在请面试官收尾…');
    } else {
      riPill('回答中', '');
      riStatus('面试官正在读你的回答…');
    }
    riHint('等面试官说完再作答');
    LXR.interviewChat(payload, function(ev){ riOnEvent(run, ev); }, ctrl ? { signal: ctrl.signal } : undefined)
      .then(function(){
        if(!riAlive(run)) return;
        run.busy = false;
        riSync();
        if(kind === 'end' && !run.summaryRequested) riEnsureSummary(run);
        else if(!run.ready && !run.completed && !run.summaryRequested && !run.ended){
          riSetStatusSafe(run, '这一轮流式返回结束了，但没收到完整问题，可以点「发送回答」前先关掉重开');
        }
      })
      .catch(function(error){
        if(!riAlive(run)) return;
        if(error && error.name === 'AbortError') return;
        riFail(run, error, kind);
      });
  }

  // 只有当前 run 才有资格改 DOM；关闭弹窗后到达的事件全部丢弃。
  function riSetStatusSafe(run, text){
    if(riAlive(run)) riStatus(text);
  }

  function riFail(run, error, kind){
    if(!riAlive(run)) return;
    run.busy = false;
    run.ready = false;
    var status = error && error.status;
    if(kind === 'end' && status === 409 && run.sessionId){
      riEnsureSummary(run);
      return;
    }
    var message = riErrorText(error);
    riSync();
    if(kind === 'open' && riHardFail(error)){
      closeRealInterview();
      toast(message);
      return;
    }
    riPill('出错', 'err');
    riStatus(message, 'err');
    riHint('可以关掉重开，或再试一次');
    riMsg('sys', message);
  }

  function riOnEvent(run, ev){
    if(!riAlive(run) || !ev || typeof ev !== 'object') return;
    var type = ev.type || '';
    if(typeof ev.revision === 'number' && ev.revision >= 0) run.revision = ev.revision;

    if(type === 'session.ready' || (!run.sessionId && ev.sessionId)){
      if(ev.sessionId){ run.sessionId = Number(ev.sessionId); }
      var sess = $('#riSession');
      if(sess) sess.textContent = run.sessionId ? '会话 #' + run.sessionId : '会话未建立';
      riPill('进行中', 'on');
      riSetStatusSafe(run, '会话已建立，面试官准备提问…');
      return;
    }

    if(type === 'turn.started'){
      run.qText = '';
      run.interviewerName = ev.interviewer && ev.interviewer.name ? String(ev.interviewer.name) : '面试官';
      run.streamP = riMsg('ai', '', run.interviewerName);
      riQuestion('正在组织问题…');
      riPill('提问中', '');
      riSetStatusSafe(run, '面试官正在提问…');
      riHint('等面试官把问题说完…');
      riSync();
      return;
    }

    if(type === 'interviewer.delta'){
      var content = typeof ev.content === 'string' ? ev.content : '';
      if(!content) return;
      if(!run.streamP) run.streamP = riMsg('ai', '', run.interviewerName || '面试官');
      run.qText = (run.qText || '') + content;
      run.streamP.textContent = run.qText;
      riQuestion(run.qText);
      riScroll();
      return;
    }

    if(type === 'turn.completed'){
      if(run.completed || run.summaryRequested){
        riSync();
        return;
      }
      run.busy = false;
      run.ready = true;
      if(run.qText) riQuestion(run.qText);
      riPill('等你回答', 'wait');
      riSetStatusSafe(run, kindLabel(run.kind));
      riHint('Ctrl + Enter 发送 · 随时可以结束面试');
      riSync();
      return;
    }

    if(type === 'round.ended'){
      var round = Number(ev.round) || RI_ROUNDS;
      run.ready = false;
      run.busy = false;
      riSync();
      if(round >= RI_ROUNDS){
        riPill('已结束', 'done');
        riEnsureSummary(run);
      } else {
        riSetStatusSafe(run, '第 ' + round + ' 轮结束，准备进入下一轮…');
      }
      return;
    }

    if(type === 'session.completed'){
      run.completed = true;
      run.ready = false;
      run.busy = false;
      riSync();
      riPill('已结束', 'done');
      riSetStatusSafe(run, '面试已结束，正在生成报告…');
      riEnsureSummary(run);
      return;
    }

    if(type === 'error'){
      run.busy = false;
      run.ready = false;
      riSync();
      var message = typeof ev.error === 'string' && ev.error ? ev.error : '面试服务返回了错误';
      if(ev.code) message += '（' + ev.code + '）';
      riPill('出错', 'err');
      riSetStatusSafe(run, message);
      riMsg('sys', message);
      riHint(ev.retryable ? '可以再试一次' : '可以先关闭弹窗，用演示模拟继续练');
      return;
    }
  }

  function kindLabel(kind){
    if(kind === 'end') return '已收尾，正在整理报告…';
    if(kind === 'answer') return '追问说完了，接着回答';
    return '问题说完了，轮到你了';
  }

  function riEnsureSummary(run){
    if(!riAlive(run) || run.summaryRequested) return;
    if(!run.sessionId){ riSetStatusSafe(run, '会话还没建立，暂时拿不到报告'); return; }
    run.summaryRequested = true;
    run.busy = true;
    run.ready = false;
    riSync();
    riPill('生成报告', 'wait');
    riSetStatusSafe(run, '正在汇总这场面试的回答…');
    riHint('报告生成中，关掉弹窗会中止');
    var ctrl = null;
    try { ctrl = new AbortController(); run.aborts.push(ctrl); } catch(e) { ctrl = null; }
    LXR.interviewSummary(run.sessionId, 'zh', function(ev){
      if(!riAlive(run) || !ev || typeof ev !== 'object') return;
      if(ev.done === true && ev.report){
        riRenderReport(run, ev.report);
        return;
      }
      if(ev.done === true && ev.skipped){
        run.busy = false;
        riSync();
        riPill('没有报告', 'wait');
        riSetStatusSafe(run, '这场的回答太少，暂时没有生成报告');
        return;
      }
      if(typeof ev.error === 'string' && ev.error){
        run.busy = false;
        riSync();
        riPill('报告失败', 'err');
        riSetStatusSafe(run, '报告生成失败：' + ev.error);
        return;
      }
      if(ev.phase === 'writing'){
        riSetStatusSafe(run, '报告已开始生成，正在写评估…');
        return;
      }
      if(typeof ev.content === 'string' && ev.content){
        run.reportChars = (run.reportChars || 0) + ev.content.length;
        riSetStatusSafe(run, '正在写报告…（已收到 ' + run.reportChars + ' 字）');
      }
    }, ctrl ? { signal: ctrl.signal } : undefined)
      .then(function(){
        if(!riAlive(run) || run.reportDone) return;
        run.busy = false;
        riSync();
        riPill('没有报告', 'wait');
        riSetStatusSafe(run, '报告流结束了，但没有收到完整报告，可以再点一次结束面试重试');
      })
      .catch(function(error){
        if(!riAlive(run)) return;
        if(error && error.name === 'AbortError') return;
        run.busy = false;
        riSync();
        riPill('报告失败', 'err');
        riSetStatusSafe(run, '报告生成失败：' + riErrorText(error), 'err');
      });
  }

  function riRenderReport(run, report){
    if(!riAlive(run)) return;
    run.busy = false;
    run.reportDone = true;
    riSync();
    var box = $('#riRep'); if(!box) return;
    var verdict = (report && report.verdict) || {};
    var radar = report && Array.isArray(report.radar) ? report.radar : [];
    var plan = (report && report.actionPlan) || {};
    var grade = verdict.grade ? esc(verdict.grade) : '—';
    var hire = verdict.hireLevel ? esc(verdict.hireLevel) : (verdict.pass ? '通过' : '未通过');
    var headline = verdict.headline ? esc(verdict.headline) : '这场面试已完成';
    var vote = verdict.vote ? esc(verdict.vote) : (verdict.pass ? 'PASS' : 'NO PASS');

    var html = '<div class="rirephead">'
      + '<div class="rirepgrade"><b>' + grade + '</b><span>' + hire + '</span></div>'
      + '<div class="rirepv">'
      +   '<span class="rirepbadge">面试报告</span>'
      +   '<h3>' + headline + '</h3>'
      +   '<p>委员会结论 · ' + vote + '</p>'
      + '</div></div>';

    html += '<section class="rirepsec"><h4>6 维评估</h4><div class="riradar">'
      + (radar.length ? radar.map(function(d, ix){
          var score = Number(d && d.score);
          if(!isFinite(score)) score = 0;
          score = Math.max(0, Math.min(100, Math.round(score)));
          return '<div class="rirow">'
            + '<span class="rinum">' + ('0' + (ix + 1)).slice(-2) + '</span>'
            + '<div class="riname"><b>' + esc(d && d.dimension ? d.dimension : '维度') + '</b>'
            + '<span>' + esc(d && d.diagnosis ? d.diagnosis : '') + '</span></div>'
            + '<div class="ribar"><i style="width:' + score + '%"></i></div>'
            + '<span class="riscore">' + score + '</span>'
            + '</div>';
        }).join('') : '<p class="rirepempty">这份报告没有返回分项评估。</p>')
      + '</div></section>';

    var groups = [['immediate', '立刻要做'], ['practice', '专项练习'], ['reading', '阅读建议']];
    var planHTML = groups.map(function(g){
      var list = plan && Array.isArray(plan[g[0]]) ? plan[g[0]] : [];
      if(!list.length) return '';
      return '<div class="riplangroup"><h5>' + g[1] + '</h5><ul>'
        + list.map(function(item){ return '<li>' + esc(item) + '</li>'; }).join('')
        + '</ul></div>';
    }).join('');
    html += '<section class="rirepsec"><h4>下一步行动</h4><div class="riplan">'
      + (planHTML || '<p class="rirepempty">这份报告没有返回行动建议。</p>')
      + '</div></section>';

    html += '<div class="rirepfoot">'
      + '<button class="btn-ghost" type="button" data-riagain>再面一次</button>'
      + '<button class="btn-dark" type="button" data-riclose>关闭报告</button>'
      + '</div>';

    box.innerHTML = html;
    box.hidden = false;
    var dlg = $('#riDlg'); if(dlg) dlg.classList.add('reported');
    var chat = $('#riChat'); if(chat) chat.scrollTop = chat.scrollHeight;
    riPill('已出报告', 'done');
    riStatus('报告已生成 · 关掉弹窗后原来的 25 分钟演示模拟照常可用');
    riHint('报告只保存在这次弹窗里');
    if(box.scrollTop) box.scrollTop = 0;
  }

  function sendRealAnswer(){
    if(!ri || !riAlive(ri)) return;
    var run = ri;
    if(run.busy){ toast('面试官还在说话，等这句说完再发'); return; }
    if(!run.sessionId){ toast('会话还没建立，稍等一下'); return; }
    if(run.ended || run.completed || run.summaryRequested){ toast('这场面试已经结束'); return; }
    if(!run.ready){ toast('等面试官把问题说完再回答'); return; }
    var box = $('#riText');
    var answer = box ? String(box.value || '').trim() : '';
    if(!answer){ toast('先写一点回答再发送'); if(box) box.focus(); return; }
    if(answer.length > 4000) answer = answer.slice(0, 4000);
    riMsg('me', answer);
    if(box) box.value = '';
    run.ready = false;
    riStartChat(run, 'answer', {
      sessionId: run.sessionId,
      revision: run.revision,
      inputSource: 'typed',
      answer: answer,
      clientRequestId: riRand(),
      jobId: run.jobId,
      resumeId: run.resumeId,
      language: 'zh',
      mode: 'single',
      totalRounds: RI_ROUNDS
    });
  }

  function endRealInterview(){
    if(!ri || !riAlive(ri)) return;
    var run = ri;
    if(run.ended || run.completed || run.summaryRequested){
      if(run.sessionId) riEnsureSummary(run);
      else closeRealInterview();
      return;
    }
    if(run.busy){ toast('面试官还在说话，等这句说完再结束'); return; }
    run.ended = true;
    run.ready = false;
    riSync();
    riMsg('sys', '你结束了这场面试。');
    if(!run.sessionId){ closeRealInterview(); return; }
    riStartChat(run, 'end', {
      sessionId: run.sessionId,
      revision: run.revision,
      inputSource: 'typed',
      clientRequestId: riRand(),
      jobId: run.jobId,
      resumeId: run.resumeId,
      language: 'zh',
      mode: 'single',
      totalRounds: RI_ROUNDS,
      endInterview: true
    });
  }

  /* ==================================================== 简历管理：文件夹 */
  var resFilter = '', fmCfg = null, fmPick = null;

  function resFoldersHTML(){
    var out = '<button class="fchip'+(!resFilter?' on':'')+'" data-rf="">全部 <b>'+resData.items.length+'</b></button>';
    var atsN = resData.items.filter(function(i){ return i.ats; }).length;
    if(atsN){
      out += '<button class="fchip'+(resFilter===':ats'?' on':'')+'" data-rf=":ats"><i class="fdot"></i><span>ATS 优化</span><b>'+atsN+'</b></button>';
    }
    resData.folders.forEach(function(f){
      var n = resData.items.filter(function(i){ return i.folder===f.id; }).length;
      out += '<button class="fchip'+(resFilter===f.id?' on':'')+'" draggable="true" title="拖动可调整顺序" data-rf="'+f.id+'">'
        + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>'
        + '<span>'+esc(f.name)+'</span><b>'+n+'</b></button>';
    });
    out += '<button class="fnew" data-fnew>+ 新建文件夹</button>';
    if(resFilter && resFilter!==':ats'){
      out += '<div class="lm"><button class="btn-ghost" data-fren>重命名</button>'
        + '<button class="btn-ghost" data-fdel>删除文件夹</button></div>';
    }
    return out;
  }

  function moveFolderOrder(fromId, toId, after){
    if(fromId===toId) return;
    var byId = {}; resData.folders.forEach(function(f){ byId[f.id] = f; });
    var ids = resData.folders.map(function(f){ return f.id; });
    var fi = ids.indexOf(fromId); if(fi<0) return;
    ids.splice(fi,1);
    var ti = ids.indexOf(toId); if(ti<0) return;
    ids.splice(after ? ti+1 : ti, 0, fromId);
    resData.folders = ids.map(function(id){ return byId[id]; }).filter(Boolean);
    saveRes(); renderRes();
    toast('已调整文件夹顺序');
  }

  function renderRes(){
    var bar = $('#foldBar'), list = $('#resList'), dz = $('#dropZone');
    if(!bar || !list) return;
    bar.innerHTML = resFoldersHTML();
    if(dz) dz.style.display = (resFilter===':ats') ? 'none' : '';
    var items = resData.items.filter(function(it){
      if(resFilter===':ats') return !!it.ats;
      return !resFilter || it.folder===resFilter;
    });
    if(!items.length){
      list.innerHTML = '<div class="rempty">'+(resFilter===':ats'
        ? '还没有 ATS 优化版简历。做一次 ATS 优化，优化完成会自动归档到这里。'
        : resFilter
        ? '这个文件夹还没有简历。可以在 ATS 优化后保存一版，或把已有简历「移动」进来。'
        : '还没有简历，先上传一份；ATS 优化保存的新版本也会出现在这里。')+'</div>';
      return;
    }
    list.innerHTML = items.map(function(it){
      var cur = resCur===it.id;
      return '<div class="rit">'
        + '<div class="rfile"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/></svg></div>'
        + '<div><div class="rname pvlink" data-pv="'+it.id+'" title="预览这份简历">'+esc(it.name)
        +   (it.ats?'<span class="rtag opt"><i></i>ATS 优化</span>':'')
        +   (cur?'<span class="rtag">ATS 使用中</span>':'')+'</div>'
        +   (it.ats && it.job?'<div class="rjob"><b>'+esc(it.company || '')+'</b><span>·</span><span>'+esc(it.job)+'</span></div>':'')
        +   '<div class="rsub"><span>'+esc(it.ver)+'</span><span>·</span><span>'+esc(resFolderName(it.folder))+'</span>'
        +     '<span>·</span><span>PDF · '+esc(it.size)+'</span>'
        +     (it.score!=null?'<span>·</span><span class="rscore">匹配 '+it.score+'%</span>':'')
        +     (it.accept?'<span>·</span><span>采纳 '+esc(it.accept)+' 处改动</span>':'')
        +     ((it.job && !it.ats)?'<span>·</span><span>'+esc(it.job)+'</span>':'')
        +     '<span>·</span><span>更新于 '+esc(it.upd)+'</span>'
        +   '</div></div>'
        + '<div class="racts">'
        +   '<button class="btn-ghost rsa" data-pv="'+it.id+'">预览</button>'
        +   (cur?'':'<button class="btn-ghost rsa" data-ruse="'+it.id+'">设为使用</button>')
        +   '<button class="btn-ghost rsa" data-rmove="'+it.id+'">移动</button>'
        +   '<button class="btn-ghost rsa" data-rren="'+it.id+'">重命名</button>'
        +   '<button class="ico" data-rdel="'+it.id+'" aria-label="删除">'+IC.trash+'</button>'
        + '</div></div>';
    }).join('');
  }

  /* ---------- 简历预览 ---------- */
  var pvCtx = null;
  function runByResId(id){
    var hit = null;
    QUE.ats.forEach(function(it){ (it.h||[]).forEach(function(r){ if(r.resId===id) hit = r; }); });
    return hit;
  }
  function pvGuessAcc(it, ch){
    var lr = it.jobKey ? lastRun('ats', it.jobKey) : null;
    if(!lr || it.score==null) return null;
    var base = lr.baseScore!=null ? lr.baseScore : lr.score;
    var delta = it.score - base, want = parseInt(String(it.accept||'0/6').split('/')[0], 10);
    var n = ch.length, best = null;
    for(var m=0; m<(1<<n) && !best; m++){
      var cnt=0, s=0;
      for(var i=0;i<n;i++){ if(m&(1<<i)){ cnt++; s+=ch[i].w; } }
      if(cnt===want && s===delta){
        best = {};
        for(var i2=0;i2<n;i2++) best[ch[i2].id] = (m&(1<<i2)) ? 1 : 0;
      }
    }
    return best;
  }
  function pvAccOf(it, ch){
    if(it.acc) return it.acc;
    var r = runByResId(it.id);
    if(r && r.accMap) return r.accMap;
    return pvGuessAcc(it, ch);
  }
  /* 预览抬头只用真实资料（meState / LXR.meProfile）；缺失字段留空，姓名缺失显示「未填写」，
     不回落任何演示姓名 / 邮箱 / 城市 / GitHub。 */
  function pvHeaderHTML(){
    var d = meData();
    var p = (window.LXR && LXR.meProfile) || {};
    var name = String(d.name || p.name || '').trim();
    var mail = String(d.mail || p.mail || '').trim();
    var loc  = String(d.loc  || p.loc  || '').trim();
    if(!name){
      return '<div class="pvhd"><div class="pvnm">未填写</div>'
        + '<div class="pvcx">还没有简历，先上传一份；预览抬头会自动填好</div></div>';
    }
    var line = [];
    if(mail) line.push(esc(mail));
    if(loc) line.push(esc(loc));
    return '<div class="pvhd"><div class="pvnm">' + esc(name) + '</div>'
      + (line.length ? '<div class="pvcx">' + line.join(' · ') + '</div>' : '')
      + '</div>';
  }
  function pvPaperHTML(it, hi){
    var j = it.jobKey ? findJob(it.jobKey) : null;
    var fnName = j ? j.fn : (it.job && it.job.indexOf('数据')>=0 ? 'Data Engineer' : 'Software Engineer');
    var secs = resumeBase({fn:fnName});
    var ch = j ? optChanges(j) : [];
    var acc = ch.length ? pvAccOf(it, ch) : null;
    var map = {};
    ch.forEach(function(c){ if(!c.add) map[c.sec+'|'+c.line] = c; });
    var out = '<div class="pvpaper">' + pvHeaderHTML();
    secs.forEach(function(sec, si){
      out += '<div class="pvsec"><div class="pvh">'+esc(sec.h)+'</div>';
      sec.lines.forEach(function(t, li){
        var c = map[si+'|'+li], on = c && acc && acc[c.id];
        if(on && hi) out += '<div class="pvline chg"><span>'+esc(c.after)+'</span><em>'+esc(c.kind)+'</em></div>';
        else out += '<div class="pvline">'+esc(on ? c.after : t)+'</div>';
      });
      ch.forEach(function(c){
        if(c.add && c.sec===si && acc && acc[c.id]){
          out += hi
            ? '<div class="pvline chg"><span>'+esc(c.after)+'</span><em>'+esc(c.kind)+'</em></div>'
            : '<div class="pvline">'+esc(c.after)+'</div>';
        }
      });
      out += '</div>';
    });
    return out + '</div>';
  }
  function openPv(id){
    var it = resById(id); if(!it) return;
    pvCtx = {id:id, hi:true};
    var j = it.jobKey ? findJob(it.jobKey) : null;
    var ch = j ? optChanges(j) : [];
    var acc = ch.length ? pvAccOf(it, ch) : null;
    var rr = runByResId(id), recorded = !!(it.acc || (rr && rr.accMap));
    var n = 0; ch.forEach(function(c){ if(acc && acc[c.id]) n++; });
    $('#pvTitle').textContent = it.name;
    $('#pvSub').innerHTML = '<span>'+esc(it.ver)+'</span><span>·</span><span>'+esc(resFolderName(it.folder))+'</span>'
      + (it.score!=null?'<span>·</span><span class="pvsc">匹配 '+it.score+'%</span>':'')
      + '<span>·</span><span>PDF · '+esc(it.size)+'</span>'
      + '<span>·</span><span>更新于 '+esc(it.upd)+'</span>'
      + (resCur===it.id?'<span class="pvcur">ATS 使用中</span>':'');
    $('#pvBody').innerHTML = pvPaperHTML(it, true);
    $('#pvBody').scrollTop = 0;
    $('#pvNote').textContent = !it.jobKey
      ? '原始简历 · 还没针对具体岗位做优化'
      : (!ch.length
          ? '匹配 '+it.score+'% · 这个岗位的改动明细已经取不到，按已保存版本原文展示'
          : '匹配 '+it.score+'% · 采纳 '+n+'/'+ch.length+' 处改动'
            + (recorded ? ' · 荧光黄 = 改过的句子' : ' · 改动明细未记录，按评分还原'));
    var hb = $('#pvHi'); hb.style.display = (it.jobKey && ch.length) ? '' : 'none'; hb.classList.toggle('on', true); hb.textContent = '标注改动';
    $('#pvUse').style.display = (resCur===it.id) ? 'none' : '';
    $('#pvMask').classList.add('on');
  }
  function closePv(){ $('#pvMask').classList.remove('on'); pvCtx = null; }

  function resById(id){ for(var i=0;i<resData.items.length;i++){ if(resData.items[i].id===id) return resData.items[i]; } return null; }
  function folderById(id){ for(var i=0;i<resData.folders.length;i++){ if(resData.folders[i].id===id) return resData.folders[i]; } return null; }

  function openFm(cfg){
    fmCfg = cfg; fmPick = cfg.pick || null;
    $('#fmBadge').textContent = cfg.badge || '简历';
    $('#fmTitle').textContent = cfg.title || '';
    $('#fmNote').textContent = cfg.note || '';
    $('#fmBody').innerHTML = cfg.body || '';
    $('#fmOk').textContent = cfg.okText || '确定';
    $('#fmOk').className = cfg.danger ? 'btn-del p' : 'btn-lime p';
    $('#fmMask').classList.add('on');
    if(cfg.onOpen) cfg.onOpen();
    var inp = $('#fmInput');
    if(inp){ inp.focus(); inp.select(); }
  }
  function closeFm(){ $('#fmMask').classList.remove('on'); fmCfg = null; fmPick = null; }

  function askFolderNew(){
    openFm({badge:'文件夹', title:'新建文件夹', note:'给这一批简历一个归属，之后可以随时改名或移动。',
      body:'<input class="fmin" id="fmInput" placeholder="例如：2027 秋招 / 投产品岗">',
      okText:'创建',
      onOk:function(v){
        v = (v||'').trim();
        if(!v){ toast('先给文件夹起个名字'); return; }
        if(resData.folders.some(function(f){ return f.name===v; })){ toast('已经有同名文件夹了'); return; }
        var id = 'f'+Date.now();
        resData.folders.push({id:id, name:v});
        saveRes(); resFilter = id; closeFm(); renderRes();
        toast('已新建文件夹「'+v+'」');
      }});
  }
  function askFolderRename(){
    var f = folderById(resFilter); if(!f) return;
    openFm({badge:'文件夹', title:'重命名文件夹', note:'只改名字，里面的简历不受影响。',
      body:'<input class="fmin" id="fmInput" value="'+esc(f.name)+'">',
      okText:'保存',
      onOk:function(v){
        v = (v||'').trim();
        if(!v){ toast('名字不能为空'); return; }
        f.name = v; saveRes(); closeFm(); renderRes();
        toast('文件夹已改名为「'+v+'」');
      }});
  }
  function askFolderDel(){
    var f = folderById(resFilter); if(!f) return;
    var n = resData.items.filter(function(i){ return i.folder===f.id; }).length;
    openFm({badge:'文件夹', title:'删除文件夹「'+esc(f.name)+'」？', danger:true,
      note: n ? '里面有 '+n+' 份简历，删除文件夹后这些简历会移到「默认」，不会被删掉。' : '这个文件夹是空的，删除不会影响任何简历。',
      okText:'删除文件夹',
      onOk:function(){
        resData.items.forEach(function(i){ if(i.folder===f.id) i.folder='f0'; });
        resData.folders = resData.folders.filter(function(x){ return x.id!==f.id; });
        saveRes(); resFilter=''; closeFm(); renderRes();
        toast(n ? '文件夹已删除，'+n+' 份简历移到「默认」' : '文件夹已删除');
      }});
  }
  function askResMove(id){
    var it = resById(id); if(!it) return;
    var body = '<div class="fmpicks">' + resData.folders.map(function(f){
      return '<button class="fmpick'+(it.folder===f.id?' on':'')+'" data-fpick="'+f.id+'">'
        + '<span>'+esc(f.name)+'</span><b style="font-weight:400;font-size:11px;color:var(--muted-2)">'
        + resData.items.filter(function(x){ return x.folder===f.id; }).length+' 份</b></button>';
    }).join('') + '</div>';
    openFm({badge:'移动简历', title:'把「'+esc(it.name)+'」移到哪？', body:body, okText:'移动到这里',
      pick:it.folder,
      onOk:function(v, pick){
        if(!pick){ toast('先选一个文件夹'); return; }
        it.folder = pick; saveRes(); closeFm(); renderRes();
        toast('已移到「'+resFolderName(pick)+'」');
      }});
  }
  function askResRename(id){
    var it = resById(id); if(!it) return;
    openFm({badge:'重命名', title:'改个文件名',
      body:'<input class="fmin" id="fmInput" value="'+esc(it.name)+'">', okText:'保存',
      onOk:function(v){
        v = (v||'').trim();
        if(!v){ toast('文件名不能为空'); return; }
        it.name = v; saveRes(); closeFm(); renderRes();
        toast('已改名为「'+v+'」');
      }});
  }
  function askResDel(id){
    var it = resById(id); if(!it) return;
    var cur = resCur===it.id;
    openFm({badge:'删除简历', title:'删除「'+esc(it.name)+'」？', danger:true,
      note: cur ? '这是 ATS 正在使用的一版，删除后会切回默认简历，且无法恢复。' : '删除后无法恢复，ATS 里已有的优化记录不受影响。',
      okText:'删除',
      onOk:function(){
        function finish(){
          resData.items = resData.items.filter(function(x){ return x.id!==id; });
          if(cur){ resCur = resData.items.length ? resData.items[0].id : ''; lsSet(K_RES_CUR, resCur); }
          saveRes(); closeFm(); renderRes();
          toast('已删除「'+esc(it.name)+'」');
        }
        if(window.LXR && LXR.deleteResume && it.realId){
          LXR.deleteResume(it.realId).then(finish).catch(function(error){
            var isLocal = location.hostname==='localhost' || location.hostname==='127.0.0.1';
            if(error.status===404){
              finish();
              toast('简历已不存在，已从本机移除「'+it.name+'」');
            } else if(isLocal && (error.status===500 || error.status===403 || error.status===405)){
              finish();
              toast('本地只读：已从本机移除「'+it.name+'」');
            } else {
              toast('删除失败，请重试');
            }
          });
          return;
        }
        finish();
      }});
  }

  /* ==================================================== AI 选岗（服务端匹配） */
  /* 这一块只负责调用 POST /api/ai/match（stream:true）并展示服务端结果。
     分数、推荐类型、证据、缺口全部来自接口，前端不再有任何评分公式。 */
  var MATCH_REGIONS = [
    {v:'美国',t:'美国'}, {v:'加拿大',t:'加拿大'}, {v:'英国',t:'英国'},
    {v:'新加坡',t:'新加坡'}, {v:'香港',t:'香港'}, {v:'澳大利亚',t:'澳大利亚'}
  ];
  var MATCH_DIRECTIONS = [
    {v:'SDE',t:'软件工程'}, {v:'ML/AI',t:'AI / ML'}, {v:'Data',t:'数据'},
    {v:'PM',t:'产品'}, {v:'Infra',t:'基础设施'}
  ];
  var MATCH_JOBTYPES = [{v:'实习',t:'实习'}, {v:'校招',t:'校招'}, {v:'社招',t:'社招'}];
  var MATCH_SPONSORSHIP = [
    {v:'',t:'跟随画像'}, {v:'any',t:'不限'}, {v:'exclude_no',t:'排除不支持'}, {v:'require_yes',t:'只要明确支持'}
  ];
  var MATCH_BREAKDOWN_LABELS = {
    ats:'ATS 命中度', keywords:'关键词匹配', experience:'经验匹配',
    evidence:'证据充分度', region:'地区匹配', profile_fit:'岗位方向契合'
  };
  var MATCH_STAGES = [
    {k:'retrieval',t:'检索候选'}, {k:'ranking',t:'服务端排序'}, {k:'explaining',t:'逐条解释'}
  ];
  var MATCH_STAGE_TEXT = {retrieval:'正在检索候选岗位…', ranking:'正在按简历排序…', explaining:'正在逐条写解释…', complete:'匹配完成'};
  /* 报告条数：后端 reportLimit 默认 8、上限 24；explainLimit 默认 8（多出来的行
     会是 explain_status:'pending'，卡片上如实提示「解释生成中」）。 */
  var MATCH_LIMITS = [8, 16, 24];
  var MATCH = {
    filters:null, running:false, abort:null, matches:[], meta:null, error:null,
    stage:'', stageCurrent:0, stageTotal:0, cancelled:false, stale:true, done:false,
    open:{}, cooldownUntil:0, cooldownTimer:0, forResume:'',
    explainInflight:false, explainAbort:null, explainError:''
  };

  function matchConfirmedItem(){
    var items = (window.LXR && LXR.resumeItems) || [];
    for(var i=0;i<items.length;i++){
      if(items[i] && items[i].realId && items[i].confirmed) return items[i];
    }
    return null;
  }
  function matchHasRealResume(){
    var items = (window.LXR && LXR.resumeItems) || [];
    for(var i=0;i<items.length;i++){ if(items[i] && items[i].realId) return true; }
    return false;
  }
  function matchRegionLabel(code){
    /* 后端 regions 收的是中文地区标签（美国/加拿大/…），不是地区代码 */
    var map = {us:'美国', ca:'加拿大', uk:'英国', sg:'新加坡', hk:'香港', au:'澳大利亚'};
    return map[code] || '';
  }
  function matchDefaultFilters(){
    var f = { regions:[], directions:[], jobTypes:[], sponsorship:'', reportLimit:8 };
    var item = matchConfirmedItem();
    var m = (item && item.match) || null;
    if(!m) return f;
    (m.regions || []).forEach(function(code){
      var label = matchRegionLabel(code);
      if(label && f.regions.indexOf(label) < 0) f.regions.push(label);
    });
    var stageTypes = { junior:['实习'], returning_intern:['实习','校招'], senior:['校招'], experienced:['社招'] };
    (stageTypes[m.careerStage] || []).forEach(function(t){
      if(f.jobTypes.indexOf(t) < 0) f.jobTypes.push(t);
    });
    var dirMap = fnFromRoles(m.roles || []).map(function(c){ return FN_DIRECTION[c]; });
    dirMap.forEach(function(d){ if(d && f.directions.indexOf(d) < 0) f.directions.push(d); });
    /* 签证状态需要 sponsor 时，默认排除明确不支持的岗位；其余交给服务端画像判断 */
    if(/^us_(h1b|opt|stem_opt|cpt)$/.test(String(m.visaStatus || '').toLowerCase())
       && f.regions.indexOf('美国') > -1) f.sponsorship = 'exclude_no';
    return f;
  }

  function matchChipsHTML(kind, options, selected, multi){
    return options.map(function(o){
      var on = multi ? selected.indexOf(o.v) > -1 : selected === o.v;
      return '<button type="button" class="mchip' + (on ? ' on' : '') + '" data-mf="' + kind + '"'
        + ' data-mv="' + esc(o.v) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(o.t) + '</button>';
    }).join('');
  }
  function renderMatchFilters(){
    var box = $('#matchFilters'); if(!box) return;
    var f = MATCH.filters || matchDefaultFilters();
    MATCH.filters = f;
    var rows = [
      {kind:'region', label:'地区', opts:MATCH_REGIONS, sel:f.regions, multi:true},
      {kind:'direction', label:'方向', opts:MATCH_DIRECTIONS, sel:f.directions, multi:true},
      {kind:'jobType', label:'岗位类型', opts:MATCH_JOBTYPES, sel:f.jobTypes, multi:true},
      {kind:'sponsorship', label:'赞助', opts:MATCH_SPONSORSHIP, sel:f.sponsorship, multi:false}
    ];
    box.innerHTML = rows.map(function(row){
      return '<div class="mfg"><span class="mfl">' + row.label + '</span><div class="mfc">'
        + matchChipsHTML(row.kind, row.opts, row.sel, row.multi)
        + '</div></div>';
    }).join('') + '<div class="mfhint">不选 = 不限；默认值来自已确认的简历画像。</div>';
  }
  function toggleMatchFilter(field, value){
    var f = MATCH.filters; if(!f) return;
    function flip(arr){
      var at = arr.indexOf(value);
      if(at > -1) arr.splice(at, 1); else arr.push(value);
    }
    if(field === 'region') flip(f.regions);
    else if(field === 'direction') flip(f.directions);
    else if(field === 'jobType') flip(f.jobTypes);
    else if(field === 'sponsorship') f.sponsorship = f.sponsorship === value ? '' : value;
    renderMatchFilters();
  }

  function matchGateHTML(){
    if(!matchHasRealResume()){
      return '<div class="card"><div class="empty">'
        + '<div class="ic">' + IC.doc + '</div>'
        + '<h3>先上传一份简历</h3>'
        + '<p>AI 选岗按你已确认的简历画像打分。<br>没有简历时不会用演示数据凑结果。</p>'
        + '<button class="btn-lime" type="button" data-go="me">去上传简历</button>'
        + '</div></div>';
    }
    return '<div class="card"><div class="empty">'
      + '<div class="ic">' + IC.spark + '</div>'
      + '<h3>求职画像还没确认</h3>'
      + '<p>服务端只给「已确认画像」的简历打分（未确认时接口返回 409）。<br>去简历页确认分层画像后再回来。</p>'
      + '<button class="btn-lime" type="button" data-go="resume">去简历页</button>'
      + '</div></div>';
  }
  function matchSetupHTML(item){
    var f = MATCH.filters || matchDefaultFilters();
    var name = (item && item.name) || '已确认简历';
    var opts = MATCH_LIMITS.map(function(n){
      return '<option value="' + n + '"' + (f.reportLimit === n ? ' selected' : '') + '>' + n + ' 条</option>';
    }).join('');
    return '<div class="card msetup">'
      + '<div class="mresline">'
      +   '<span class="mric">' + IC.doc + '</span>'
      +   '<div class="mrtxt"><b>' + esc(name) + '</b><span>画像已确认 · 分数由服务端确定性评分给出，前端不重算</span></div>'
      +   '<button class="lnkbtn" type="button" data-go="resume">换一份简历</button>'
      + '</div>'
      + '<div class="mfilters" id="matchFilters"></div>'
      + '<div class="mrunrow">'
      +   '<label class="mlimit">结果条数 <select id="matchLimit">' + opts + '</select></label>'
      +   '<span class="mprice">一次匹配按服务端规则扣积分</span>'
      +   '<span class="mspacer"></span>'
      +   '<button class="btn-ghost" type="button" data-mcancel id="matchCancel" hidden>取消</button>'
      +   '<button class="btn-lime" type="button" data-mstart id="matchStart">开始匹配</button>'
      + '</div>'
      + '</div>';
  }
  function matchProgressHTML(){
    var steps = MATCH_STAGES.map(function(s){
      return '<span class="mpstep" data-mps="' + s.k + '"><i></i><span>' + s.t + '</span></span>';
    }).join('<span class="mparr" aria-hidden="true">→</span>');
    return '<div class="mprog" id="matchProg" hidden>'
      + '<div class="mpsteps" id="matchSteps">' + steps + '</div>'
      + '<div class="mpbar"><i id="matchFill"></i></div>'
      + '<div class="mptext" id="matchProgTxt" role="status" aria-live="polite"></div>'
      + '</div>';
  }
  function renderMatchBalance(){
    var el = $('#matchBal'); if(!el) return;
    var bal = window.LXR && LXR.credits ? Number(LXR.credits.balance) : NaN;
    el.textContent = Number.isFinite(bal) ? '可用积分 ' + bal : '积分未知';
  }
  function renderMatch(){
    var body = $('#matchBody'); if(!body) return;
    renderMatchBalance();
    if(!matchConfirmedItem()){
      body.innerHTML = matchGateHTML();
      return;
    }
    /* 换过简历就重新按新画像推导默认筛选；同一份简历保留用户手动改过的条件 */
    var item = matchConfirmedItem();
    var rid = String(item.realId);
    if(MATCH.forResume !== rid){
      MATCH.forResume = rid;
      MATCH.filters = matchDefaultFilters();
      MATCH.matches = [];
      MATCH.meta = null;
      MATCH.error = null;
      MATCH.done = false;
      MATCH.stage = '';
      if(MATCH.explainAbort){ try{ MATCH.explainAbort.abort(); }catch(e){} }
      MATCH.explainInflight = false;
      MATCH.explainAbort = null;
      MATCH.explainError = '';
    }
    if(!MATCH.filters) MATCH.filters = matchDefaultFilters();
    body.innerHTML = matchSetupHTML(item)
      + matchProgressHTML()
      + '<div class="mnotice" id="matchNotice" hidden></div>'
      + '<div class="mresults" id="matchResults"></div>';
    renderMatchFilters();
    syncMatchControls();
    paintMatchProgress();
    paintMatchNotice();
    renderMatchResults();
  }
  function syncMatchControls(){
    var start = $('#matchStart'), cancel = $('#matchCancel'), limit = $('#matchLimit');
    var cooling = Date.now() < MATCH.cooldownUntil;
    if(start){
      start.disabled = MATCH.running || cooling;
      start.textContent = MATCH.running ? '正在匹配…'
        : cooling ? '请等 ' + Math.ceil((MATCH.cooldownUntil - Date.now())/1000) + ' 秒'
        : '开始匹配';
    }
    if(cancel) cancel.hidden = !MATCH.running;
    if(limit) limit.disabled = MATCH.running;
  }
  function paintMatchProgress(){
    var box = $('#matchProg'); if(!box) return;
    var show = MATCH.running || (!MATCH.error && (MATCH.done || MATCH.matches.length > 0));
    box.hidden = !show;
    if(!show) return;
    var order = { retrieval:0, ranking:1, explaining:2, complete:3 };
    var at = order[MATCH.stage];
    if(at === undefined) at = MATCH.running ? 0 : 3;
    $$('#matchSteps .mpstep').forEach(function(el){
      var i = order[el.dataset.mps];
      el.classList.toggle('done', at > i || (!MATCH.running && MATCH.done));
      el.classList.toggle('on', MATCH.running && at === i);
    });
    var fill = 0;
    if(MATCH.stage === 'retrieval') fill = 12;
    else if(MATCH.stage === 'ranking') fill = 45;
    else if(MATCH.stage === 'explaining') fill = 50 + (MATCH.stageTotal ? 45 * Math.min(1, MATCH.stageCurrent / MATCH.stageTotal) : 10);
    else if(MATCH.stage === 'complete' || (!MATCH.running && MATCH.done)) fill = 100;
    else if(MATCH.running) fill = 8;
    var bar = $('#matchFill'); if(bar) bar.style.width = fill + '%';
    var txt = $('#matchProgTxt'); if(!txt) return;
    if(MATCH.running){
      var base = MATCH_STAGE_TEXT[MATCH.stage] || '正在匹配…';
      txt.textContent = (MATCH.stage === 'explaining' && MATCH.stageTotal)
        ? base + ' ' + MATCH.stageCurrent + '/' + MATCH.stageTotal
        : base;
    } else if(MATCH.done){
      txt.textContent = '匹配完成 · 共 ' + MATCH.matches.length + ' 条';
    } else if(MATCH.cancelled){
      txt.textContent = '已取消，已出的结果保留在下面';
    } else {
      txt.textContent = '这次没有跑完，已保留已经出来的结果';
    }
  }
  function matchSponsorText(v){
    return v === 'yes' ? '明确支持' : v === 'no' ? '不支持' : '未注明';
  }
  function matchDeadlineText(raw){
    var ts = Date.parse(raw || '');
    if(!Number.isFinite(ts)) return { text:'未标注', cls:'' };
    var d = new Date(ts);
    var days = Math.ceil((ts - Date.now()) / 86400000);
    if(days < 0) return { text:'已过期', cls:'bad' };
    var label = (d.getMonth()+1) + ' 月 ' + d.getDate() + ' 日';
    if(days <= 7) return { text: label + ' · 剩 ' + days + ' 天', cls:'warn' };
    return { text: label, cls:'' };
  }
  function matchResultById(id){
    var want = String(id);
    for(var i=0;i<MATCH.matches.length;i++){
      if(String(MATCH.matches[i].job_id) === want) return MATCH.matches[i];
    }
    return null;
  }
  function matchCardKey(r){
    return String((r && r.company) || '') + '|' + String((r && r.job_title) || '');
  }
  /* 队列/详情复用既有入口：把选岗结果登记成一张最小的岗位卡，不并入 JOBS */
  function registerMatchCard(r){
    if(!r || !r.job_id || !r.job_title || !r.company) return null;
    var k = matchCardKey(r);
    MATCH_CARDS[k] = {
      id: String(r.job_id), c: r.company,
      i: String(r.company).trim().charAt(0).toUpperCase() || '?',
      title: r.job_title, ind: '', city: r.region || '',
      region: '',
      level: r.role_fit === 'direct' ? '方向对口' : '方向相关',
      exp: '未标注', fn: '', mode: '未标注', pay: 0,
      payText: r.salary_range || '薪资未公开', skills: [], ago: 0, fresh: false
    };
    var keys = Object.keys(MATCH_CARDS);
    if(keys.length > 60) delete MATCH_CARDS[keys[0]];
    lsSet(K_MATCH_CARDS, MATCH_CARDS);
    return MATCH_CARDS[k];
  }
  function registerMatchCards(){
    MATCH.matches.forEach(function(r){ registerMatchCard(r); });
  }
  function matchCardHTML(r){
    var id = String(r.job_id);
    var score = Number(r.match_score);
    score = Number.isFinite(score) ? Math.max(0, Math.min(100, Math.round(score))) : 0;
    var elig = r.eligibility || {};
    var blocked = elig.status === 'blocked';
    var label = blocked ? '硬性条件不符' : (JD_RECOMMEND_LABELS[r.recommendation_type] || '待评估');
    var labelCls = blocked ? ' stop' : (r.recommendation_type === 'apply_now' ? ' go' : '');
    var conf = Number(r.confidence);
    var confText = Number.isFinite(conf) ? (conf >= 75 ? '高' : conf >= 50 ? '中' : '低') : '—';
    var k = matchCardKey(r);
    var sv = isSaved(k);
    var inAts = inQueue('ats', k), inMock = inQueue('mock', k);
    var pending = r.explain_status === 'pending';
    var failed = r.explain_status === 'failed';
    var reason = String(r.match_reason || '').trim();
    if(!reason) reason = pending ? '解释还在生成中，先看分数与六维拆解。'
      : failed ? '这次解释没有生成成功，可以重试匹配。' : '这条结果暂时没有解释。';
    var ev = Array.isArray(r.evidence) ? r.evidence.slice(0, 3) : [];
    var gaps = Array.isArray(r.key_gaps) ? r.key_gaps.slice(0, 3) : [];
    var bk = r.score_breakdown || {};
    var labels = r.breakdown_labels || MATCH_BREAKDOWN_LABELS;
    var open = !!MATCH.open[id];

    var meta = [];
    if(r.region) meta.push('<span class="mm"><b>地区</b>' + esc(r.region) + '</span>');
    meta.push('<span class="mm"><b>赞助</b>' + esc(matchSponsorText(r.sponsorship)) + '</span>');
    var dl = matchDeadlineText(r.valid_through);
    meta.push('<span class="mm' + (dl.cls ? ' ' + dl.cls : '') + '"><b>截止</b>' + esc(dl.text) + '</span>');

    var fq = r.field_quality || {};
    var miss = [];
    if(fq.salary === 'missing') miss.push('薪资未公开');
    if(fq.deadline === 'missing') miss.push('截止未标注');
    if(fq.sponsorship === 'missing') miss.push('赞助未核实');
    if(fq.salary === 'pending_recheck') miss.push('薪资待复核');
    var fqHTML = '<span class="mfq">' + miss.map(function(t){ return '<i>' + esc(t) + '</i>'; }).join('')
      + '<b>置信度 ' + confText + '</b></span>';

    var why = '';
    if(elig.status === 'blocked' && (elig.reasons || []).length){
      why = '<div class="mwhy"><b>为什么不符合</b><ul>'
        + elig.reasons.slice(0, 3).map(function(t){ return '<li>' + esc(t) + '</li>'; }).join('')
        + '</ul></div>';
    } else if(elig.status === 'uncertain' && (elig.reasons || []).length){
      why = '<div class="mwhy warn"><b>需要你确认</b><ul>'
        + elig.reasons.slice(0, 3).map(function(t){ return '<li>' + esc(t) + '</li>'; }).join('')
        + '</ul></div>';
    }

    var bars = Object.keys(MATCH_BREAKDOWN_LABELS).map(function(key){
      var v = Number(bk[key]);
      if(!Number.isFinite(v)) v = 0;
      v = Math.max(0, Math.min(100, Math.round(v)));
      var text = labels[key] || MATCH_BREAKDOWN_LABELS[key];
      return '<div class="mbrkrow"><span class="mbl">' + esc(text) + '</span>'
        + '<span class="mbtrack"><i style="width:' + v + '%"></i></span>'
        + '<b class="mbv">' + v + '</b></div>';
    }).join('');

    var html = [];
    html.push('<article class="mcard2' + (blocked ? ' blocked' : '') + '" data-mcard="' + id + '">');
    html.push('<div class="mchead">');
    html.push('  <div class="mcscore"><b>' + score + '</b><span>分</span></div>');
    html.push('  <div class="mcname"><div class="mctitle">' + esc(r.job_title || '未知岗位') + '</div>'
      + '<div class="mcsub">' + esc(r.company || '未知公司') + '</div></div>');
    html.push('  <span class="mclabel' + labelCls + '">' + esc(label) + '</span>');
    html.push('</div>');
    html.push('<p class="mcreason">' + esc(reason) + '</p>');
    if(pending || failed){
      var explainBusy = pending && MATCH.explainInflight;
      var explainBad = failed || (pending && !!MATCH.explainError);
      var explainText = failed ? '解释生成失败'
        : explainBusy ? '正在生成解释（最多 8 条一批）'
        : MATCH.explainError ? '解释生成失败，可以重试'
        : '解释生成中（已返回分数与证据）';
      var explainBtn = pending
        ? '<button type="button" class="lnkbtn" data-mexplain'
          + (MATCH.explainInflight ? ' disabled aria-busy="true"' : ' aria-busy="false"') + '>'
          + (MATCH.explainInflight ? '生成中…' : (MATCH.explainError ? '重试' : '生成解释')) + '</button>'
        : '<button type="button" class="lnkbtn" data-mretry>重试匹配</button>';
      html.push('<div class="mcexp' + (explainBad ? ' bad' : '') + '">'
        + ((pending && !MATCH.explainError) || explainBusy ? '<i class="mspin" aria-hidden="true"></i>' : '')
        + '<span>' + explainText + '</span>'
        + explainBtn + '</div>');
    }
    if(ev.length){
      html.push('<div class="mcev"><b>匹配依据</b><ul>'
        + ev.map(function(t){ return '<li>' + esc(t) + '</li>'; }).join('') + '</ul></div>');
    }
    if(gaps.length){
      html.push('<div class="mcgap"><b>还差什么</b><ul>'
        + gaps.map(function(t){ return '<li>' + esc(t) + '</li>'; }).join('') + '</ul></div>');
    }
    html.push('<div class="mcmeta">' + meta.join('') + '</div>');
    html.push('<div class="mcfoot">' + fqHTML + '</div>');
    html.push(why);
    html.push('<div class="mcbrk">'
      + '<button type="button" class="mbrkbtn" data-mbrk="' + id + '" aria-expanded="' + (open ? 'true' : 'false') + '">'
      + '<span>六维拆解</span><b>' + (open ? '收起' : '展开') + '</b></button>'
      + '<div class="mbrkbody"' + (open ? '' : ' hidden') + '>' + bars
      + '<span class="mbrknote">口径：服务端确定性评分（' + esc(String(r.score_version || 'weights-1.0.0')) + '）· 同简历版本内可比</span>'
      + '</div></div>');
    html.push('<div class="mcacts">'
      + '<button class="jdbtn' + (sv ? ' on' : '') + '" type="button" data-mfav="' + id + '" data-mkey="' + esc(k) + '" aria-pressed="' + (sv ? 'true' : 'false') + '">' + (sv ? '已收藏' : '收藏') + '</button>'
      + '<button class="jdbtn' + (inAts ? ' on' : '') + '" type="button" data-mats="' + id + '" data-mkey="' + esc(k) + '">' + (inAts ? '已在 ATS 队列' : '加入 ATS') + '</button>'
      + '<button class="jdbtn' + (inMock ? ' on' : '') + '" type="button" data-mmock="' + id + '" data-mkey="' + esc(k) + '">' + (inMock ? '已在 Mock 队列' : '加入 Mock') + '</button>'
      + '<button class="jdbtn primary" type="button" data-mopen="' + id + '">看详情</button>'
      + '</div>');
    html.push('</article>');
    return html.join('');
  }
  function renderMatchResults(){
    var box = $('#matchResults'); if(!box) return;
    if(!MATCH.matches.length){
      if(MATCH.done && !MATCH.error){
        var meta = MATCH.meta && MATCH.meta.match_summary;
        var why = meta && meta.empty_reason === 'no_suitable' ? '放宽地区或赞助条件后再试一次。' : '换个方向或地区再试一次。';
        box.innerHTML = '<div class="card"><div class="empty">'
          + '<div class="ic">' + IC.scan + '</div><h3>这次没有匹配到合适的岗位</h3>'
          + '<p>' + why + '<br>不会用本地公式补一条假结果。</p></div></div>';
      } else {
        box.innerHTML = '<div class="memptyhint">选好条件后点「开始匹配」，结果会在这里逐条出现。</div>';
      }
      return;
    }
    var head = '<div class="mreshead"><b>' + MATCH.matches.length + ' 条结果</b>'
      + '<span>按服务端分数排序' + (MATCH.running ? ' · 正在更新' : '') + '</span></div>';
    box.innerHTML = head + '<div class="mlist' + (MATCH.running && MATCH.stale ? ' stale' : '') + '">'
      + MATCH.matches.map(matchCardHTML).join('') + '</div>';
  }
  function matchErrorInfo(error){
    var status = error && error.status;
    var code = error && error.code;
    var message = (error && error.message) || '';
    if(code === 'CREDIT_INSUFFICIENT' || status === 402){
      return { kind:'credits', title:'积分不足', message:'这次 AI 选岗需要扣积分，当前账户余额不够。' };
    }
    if(status === 401){ return { kind:'auth', title:'登录已过期', message:'正在跳转登录，重新登录后再试。' }; }
    if(status === 409){ return { kind:'profile', title:'简历画像还没确认', message:'服务端只给已确认画像的简历打分，先去简历页确认。' }; }
    if(status === 429){
      return { kind:'throttle', title:'匹配请求太频繁', message:'短时间内请求过多，稍等一下再试。',
        retryAfter: Number(error && error.retryAfter) || 30 };
    }
    if(status === 504){ return { kind:'timeout', title:'这次匹配超时了', message:'已经出来的结果会保留，可以缩小范围或直接重试。' }; }
    if(status === 400){ return { kind:'bad', title:'请求参数不对', message: message || '检查一下筛选条件再试。' }; }
    if(status === 502 || status === 503){ return { kind:'upstream', title:'匹配服务暂时不可用', message:'上游还没准备好，稍后重试。' }; }
    return { kind:'network', title:'匹配没跑起来', message: message || '网络或服务端出了点问题，可以重试。' };
  }
  function matchErrorHTML(err){
    var actions = [];
    if(err.kind === 'credits') actions.push('<button class="btn-ghost" type="button" data-go="pts">去积分</button>');
    if(err.kind === 'profile') actions.push('<button class="btn-ghost" type="button" data-go="resume">去简历页</button>');
    if(err.kind !== 'profile' && err.kind !== 'auth'){
      actions.push('<button class="btn-ghost" type="button" data-mretry>重试</button>');
    }
    var extra = '';
    if(err.kind === 'credits'){
      var bal = window.LXR && LXR.credits ? Number(LXR.credits.balance) : NaN;
      if(Number.isFinite(bal)) extra = ' 当前余额 ' + bal + ' 积分。';
    }
    return '<div class="mnotice bad" role="alert"><b>' + esc(err.title) + '</b>'
      + '<span>' + esc(err.message) + esc(extra) + '</span>'
      + (actions.length ? '<div class="mact">' + actions.join('') + '</div>' : '')
      + '</div>';
  }
  function paintMatchNotice(){
    var box = $('#matchNotice'); if(!box) return;
    var parts = [];
    if(MATCH.error) parts.push(matchErrorHTML(MATCH.error));
    if(MATCH.cancelled && !MATCH.running && MATCH.matches.length){
      parts.push('<div class="mnotice info"><b>已取消</b><span>已经出来的 ' + MATCH.matches.length + ' 条结果保留在下面，可以重新开始。</span></div>');
    }
    var meta = MATCH.meta;
    if(meta){
      if(meta.restored) parts.push('<div class="mnotice info"><b>恢复上次报告</b><span>24 小时内同样的筛选会直接恢复，没有重复扣积分。</span></div>');
      if(meta.partial) parts.push('<div class="mnotice warn"><b>部分解释没生成</b><span>有批次失败；分数和证据已经返回，解释可以重试。</span></div>');
      if(meta.retrieval_degraded) parts.push('<div class="mnotice warn"><b>候选范围被缩小</b><span>检索降级运行，结果可能比平时少。</span></div>');
      if(meta.persistence_warning) parts.push('<div class="mnotice info"><b>结果没存进历史</b><span>' + esc(meta.persistence_warning) + '</span></div>');
    }
    box.innerHTML = parts.join('');
    box.hidden = !parts.length;
  }
  function upsertMatch(match){
    if(!match || !match.job_id) return;
    var id = String(match.job_id), hit = false;
    for(var i=0;i<MATCH.matches.length;i++){
      if(String(MATCH.matches[i].job_id) === id){ MATCH.matches[i] = match; hit = true; break; }
    }
    if(!hit) MATCH.matches.push(match);
    registerMatchCard(match);
  }
  function startMatch(){
    if(MATCH.running) return;
    if(Date.now() < MATCH.cooldownUntil) return;
    var resumeId = confirmedResumeId();
    if(!resumeId){ MATCH.error = { kind:'profile', title:'简历画像还没确认', message:'服务端只给已确认画像的简历打分。' }; paintMatchNotice(); return; }
    if(!window.LXR || typeof LXR.matchJobs !== 'function'){ toast('当前环境拿不到匹配接口'); return; }
    var f = MATCH.filters || matchDefaultFilters();
    MATCH.filters = f;
    var payload = {
      resumeId: resumeId,
      regions: f.regions.slice(),
      directions: f.directions.slice(),
      jobTypes: f.jobTypes.slice(),
      locale: 'zh',
      stream: true,
      reportLimit: f.reportLimit
    };
    if(f.sponsorship) payload.sponsorship = f.sponsorship;
    MATCH.running = true;
    MATCH.cancelled = false;
    MATCH.error = null;
    MATCH.meta = null;
    MATCH.done = false;
    MATCH.stale = true;
    MATCH.stage = '';
    MATCH.stageCurrent = 0;
    MATCH.stageTotal = 0;
    MATCH.abort = (typeof AbortController === 'function') ? new AbortController() : null;
    if(MATCH.explainAbort){ try{ MATCH.explainAbort.abort(); }catch(e){} }
    MATCH.explainInflight = false;
    MATCH.explainAbort = null;
    MATCH.explainError = '';
    syncMatchControls();
    paintMatchNotice();
    paintMatchProgress();
    renderMatchResults();
    var renderBalanceSoon = function(){
      if(window.LXR && typeof LXR.refreshCredits === 'function'){
        LXR.refreshCredits().then(renderMatchBalance).catch(function(){});
      }
    };
    LXR.matchJobs(payload, function(ev){
      if(!ev || !ev.type) return;
      if(ev.type === 'stage'){
        MATCH.stage = ev.stage || '';
        MATCH.stageCurrent = Number(ev.current) || 0;
        MATCH.stageTotal = Number(ev.total) || 0;
        paintMatchProgress();
        return;
      }
      if(ev.type === 'ranked'){
        MATCH.matches = Array.isArray(ev.matches) ? ev.matches.slice() : [];
        MATCH.stale = false;
        registerMatchCards();
        renderMatchResults();
        paintMatchProgress();
        return;
      }
      if(ev.type === 'explanation'){
        upsertMatch(ev.match);
        MATCH.stale = false;
        renderMatchResults();
        paintMatchProgress();
        return;
      }
      if(ev.type === 'done'){
        if(ev.payload && Array.isArray(ev.payload.matches)) MATCH.matches = ev.payload.matches.slice();
        MATCH.meta = ev.payload || {};
        MATCH.stale = false;
        MATCH.done = true;
        MATCH.stage = 'complete';
        registerMatchCards();
        renderMatchResults();
        paintMatchProgress();
        paintMatchNotice();
        renderBalanceSoon();
        return;
      }
      if(ev.type === 'error'){
        MATCH.error = { kind:'sse', title:'匹配中断', message: String(ev.error || 'AI 匹配失败') };
        paintMatchNotice();
      }
    }, MATCH.abort ? { signal: MATCH.abort.signal } : {}).then(function(){
      finishMatch(null, renderBalanceSoon);
    }).catch(function(error){
      finishMatch(error, renderBalanceSoon);
    });
  }
  function finishMatch(error, renderBalanceSoon){
    MATCH.running = false;
    MATCH.abort = null;
    if(error && error.name === 'AbortError'){
      MATCH.cancelled = true;
      toast('已取消匹配，已出的结果保留');
    } else if(error){
      var info = matchErrorInfo(error);
      MATCH.error = info;
      if(info.kind === 'throttle'){
        var wait = Math.max(1, Number(info.retryAfter) || 30);
        MATCH.cooldownUntil = Date.now() + wait * 1000;
        clearTimeout(MATCH.cooldownTimer);
        MATCH.cooldownTimer = setTimeout(function(){
          MATCH.cooldownUntil = 0;
          syncMatchControls();
        }, wait * 1000);
      }
      if(info.kind === 'credits' || info.kind === 'auth') renderBalanceSoon();
    }
    MATCH.stale = false;
    syncMatchControls();
    paintMatchProgress();
    paintMatchNotice();
    renderMatchResults();
  }
  function cancelMatch(){
    if(!MATCH.running || !MATCH.abort) return;
    try{ MATCH.abort.abort(); }catch(e){}
  }
  function matchToggleSave(btn){
    var id = btn.dataset.mfav, k = btn.dataset.mkey;
    var r = matchResultById(id);
    if(r) registerMatchCard(r);
    toggleSaved(k, function(){ renderMatchResults(); }, id);
  }
  function matchQueue(type, btn){
    var id = btn.dataset.mats || btn.dataset.mmock || btn.getAttribute('data-mats') || btn.getAttribute('data-mmock');
    var k = btn.dataset.mkey;
    var r = matchResultById(id);
    if(!r) return;
    registerMatchCard(r);
    addQueue(type, k, 'wait', 'manual');
    renderQueue(type);
    renderMatchResults();
    toast(type === 'ats' ? '已加入 ATS 优化队列' : '已加入 AI Mock 队列');
  }

  /* ---- 懒解释：只对已经出了分数、但 explain_status=pending 的卡片补解释 ----
     POST /api/ai/match/explain 一次最多 8 个 id；没有检索/评分，成功就局部
     替换理由、证据、缺口，失败只在卡片上给重试。 */
  function matchPendingExplainIds(limit){
    var ids = [];
    for(var i=0;i<MATCH.matches.length;i++){
      var r = MATCH.matches[i];
      if(!r || String(r.explain_status) !== 'pending') continue;
      var id = String(r.job_id);
      if(ids.indexOf(id) < 0) ids.push(id);
      if(ids.length >= limit) break;
    }
    return ids;
  }
  function applyMatchExplanation(row){
    if(!row) return;
    var r = matchResultById(row.job_id);
    if(!r) return;
    if(row.match_reason) r.match_reason = String(row.match_reason);
    if(Array.isArray(row.evidence)) r.evidence = row.evidence.slice(0, 3);
    if(Array.isArray(row.key_gaps)) r.key_gaps = row.key_gaps.slice(0, 3);
    if(typeof row.suggestions === 'string' && row.suggestions) r.suggestions = row.suggestions;
    r.explain_status = row.explain_status === 'failed' ? 'failed'
      : row.explain_status === 'pending' ? 'pending' : 'ready';
  }
  function explainMatchPending(){
    if(MATCH.explainInflight) return;
    if(!window.LXR || typeof LXR.api !== 'function'){ toast('当前环境拿不到解释接口'); return; }
    var ids = matchPendingExplainIds(8);
    if(!ids.length) return;
    var resumeId = confirmedResumeId();
    if(!resumeId){ toast('先确认简历画像，再生成解释'); return; }
    MATCH.explainInflight = true;
    MATCH.explainError = '';
    MATCH.explainAbort = (typeof AbortController === 'function') ? new AbortController() : null;
    renderMatchResults();
    LXR.api('/api/ai/match/explain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resumeId: Number(resumeId) || resumeId, jobIds: ids.map(Number), locale: 'zh' }),
      signal: MATCH.explainAbort ? MATCH.explainAbort.signal : undefined
    }).then(function(response){
      return response.json();
    }).then(function(data){
      MATCH.explainInflight = false;
      MATCH.explainAbort = null;
      var rows = data && Array.isArray(data.explanations) ? data.explanations : null;
      if(!rows || !rows.length){
        MATCH.explainError = '解释暂时没生成出来，可以重试。';
        renderMatchResults();
        return;
      }
      rows.forEach(applyMatchExplanation);
      var left = matchPendingExplainIds(1).length > 0;
      MATCH.explainError = left ? '部分解释还没生成，可以再试一次。' : '';
      renderMatchResults();
      if(!left) toast('解释已更新');
    }).catch(function(error){
      MATCH.explainInflight = false;
      MATCH.explainAbort = null;
      if(error && error.name === 'AbortError'){ renderMatchResults(); return; }
      MATCH.explainError = '解释生成失败，可以重试。';
      renderMatchResults();
    });
  }

  /* ==================================================== 导航 */
  function go(v){
    if(!$('#v-'+v)) v='jobs';
    if(typeof closeFilters==='function') closeFilters();
    view = v;
    $$('.view').forEach(function(s){ s.classList.toggle('on', s.id==='v-'+v); });
    $$('#snav .nv').forEach(function(a){ a.classList.toggle('on', a.dataset.go===v); });
    if(v==='ats'||v==='mock'){ renderQueue(v); }
    if(v==='match'){ renderMatch(); }
    if(v==='pts'){ renderPoints(); }
    if(v==='resume'){ renderRes(); }
    if(v==='msg'){
      paintBadges();
      $$('.dotu[data-read]').forEach(function(d){ d.classList.add('off'); });
    }
    try{ history.replaceState(null,'','#'+v); }catch(e){}
    window.scrollTo(0,0);
  }

  /* ==================================================== toast */
  var toastT=null;
  function toast(msg){
    $('#toastMsg').textContent = msg;
    $('#toast').classList.add('on');
    clearTimeout(toastT);
    toastT = setTimeout(function(){ $('#toast').classList.remove('on'); }, 2300);
  }

  /* ==================================================== 个人信息：简历上传 → 自动填充 */
  var K_ME = 'lrx_app_me';
  /* 资料结构版本：旧版本曾把演示身份写成已解析资料，升级时一次性丢弃本机缓存；
     真实资料由服务端简历画像（LXR.meProfile）重建，不会回落成任何演示姓名/邮箱。 */
  var ME_VER = 2;
  /* ==================================================== 简历解析：PDF / DOCX / TXT → 结构化字段
       全部在浏览器本地完成，不上传服务器；PDF 走 FlateDecode + ASCII85 解压后取文字，
       DOCX 解 zip 读 word/document.xml，TXT 直接读。解析不到就用文件名兜底。 */
    /* 没有画像 / 没有简历时的空资料：所有身份字段留空，由上传解析或用户手动填写 */
    var ME_EMPTY = {av:'',name:'',mail:'',school:'',major:'',cohort:'',visa:'',loc:'',type:'',
      roles:[],stack:[],salary:'',modePref:'',metrics:false,fields:0,atsRuns:0,upd:''};

    var SKILL_DICT = [
      ['C#',/\bC#/],['C++',/\bC\+\+/],['Java',/\bJava\b(?!Script)/],['Python',/\bPython\b/],
      ['JavaScript',/\bJava\s?Script\b/i],['TypeScript',/\bType\s?Script\b/i],['Go',/\bGolang\b|\bGo\b(?=\s*[,/.])/],['Rust',/\bRust\b/],
      ['Scala',/\bScala\b/],['Kotlin',/\bKotlin\b/],['Swift',/\bSwift\b/],['SQL',/\bSQL\b/],
      ['React',/\bReact(?:\.js)?\b/],['Node.js',/\bNode(?:\.js|JS)\b/],['Redis',/\bRedis\b/],['Kafka',/\bKafka\b/],
      ['Docker',/\bDocker\b/],['Kubernetes',/\bKubernetes\b|\bK8s\b/],['AWS',/\bAWS\b|Amazon Web Services/],
      ['GCP',/\bGCP\b|Google Cloud/],['Azure',/\bAzure\b/],['Terraform',/\bTerraform\b/],['Spark',/\bSpark\b/],
      ['PyTorch',/\bPyTorch\b/],['TensorFlow',/\bTensorFlow\b/],['ML',/\bmachine learning\b|\bML\b/],['Git',/\bGit(?:Hub)?\b/],
      ['Pandas',/\bPandas\b/],['NumPy',/\bNumPy\b/],['Scikit-learn',/Scikit-?learn/],['MySQL',/\bMySQL\b/],
      ['PostgreSQL',/\bPostgre\s?SQL|\bPostgres\b/],['MongoDB',/\bMongoDB\b/],['Vue',/\bVue(?:\.js)?\b/],
      ['Django',/\bDjango\b/],['Flask',/\bFlask\b/],['Spring',/\bSpring(?: Boot)?\b/],['Airflow',/\bAirflow\b/],
      ['Three.js',/Three\.js/],['GraphQL',/\bGraphQL\b/],['gRPC',/\bgRPC\b/]
    ];
    var ROLE_DICT = [
      ['Frontend Engineer',/front[\s-]?end\s*(?:engineer|developer|intern|specialist)|web\s*(?:front|ui)\s*(?:engineer|developer|intern)/i],
      ['Data Engineer',/data\s*(?:engineer|scientist|analyst)/i],
      ['ML Engineer',/(?:machine\s*learning|deep\s*learning|ml)\s*(?:engineer|scientist)|machine\s*learning\b/i],
      ['Backend Engineer',/back[\s-]?end\s*(?:engineer|developer)/i],
      ['Platform Engineer',/(?:platform|infrastructure|dev\s*ops|site\s*reliability)\s*(?:engineer|developer)/i],
      ['Software Engineer',/software\s*(?:engineer|developer|development\s*engineer|dev\b)|\bsde\b/i]
    ];
    var MON_MAP = {jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12};
    var CITY_RULES = [
      [/vancouver/i,'温哥华, BC'],[/toronto/i,'多伦多, ON'],[/new york/i,'纽约, NY'],[/san francisco|bay area/i,'旧金山, CA'],
      [/seattle/i,'西雅图, WA'],[/boston/i,'波士顿, MA'],[/austin/i,'奥斯汀, TX'],[/los angeles/i,'洛杉矶, CA'],
      [/boulder/i,'博尔德, CO'],[/chicago/i,'芝加哥, IL'],[/london/i,'伦敦'],[/singapore/i,'新加坡'],[/shanghai|上海/i,'上海'],
      [/beijing|北京/i,'北京'],[/taipei|台北/i,'台北'],[/hong kong|香港/i,'香港'],[/berlin|柏林/i,'柏林'],
      [/sydney|悉尼/i,'悉尼'],[/melbourne|墨尔本/i,'墨尔本']
    ];

    function u8ToStr(b){
      var s = '', CH = 0x8000;
      for(var i=0;i<b.length;i+=CH) s += String.fromCharCode.apply(null, b.subarray(i, i+CH));
      return s;
    }
    /* ASCII85：PDF 里 /Filter [ /ASCII85Decode /FlateDecode ] 这种情况 */
    function a85(buf){
      var s = u8ToStr(buf).replace(/\s+/g,''), out = [], grp = [], i, c, v;
      for(i=0;i<s.length;i++){
        c = s.charAt(i);
        if(c === '~') break;
        if(c === 'z' && !grp.length){ out.push(0,0,0,0); continue; }
        v = s.charCodeAt(i) - 33;
        if(v < 0 || v > 84) continue;
        grp.push(v);
        if(grp.length === 5){
          var n = 0;
          for(var k=0;k<5;k++) n = n*85 + grp[k];
          out.push((n>>>24)&255, (n>>>16)&255, (n>>>8)&255, n&255);
          grp = [];
        }
      }
      if(grp.length){
        var pad = grp.length;
        while(grp.length < 5) grp.push(84);
        var m = 0;
        for(var j=0;j<5;j++) m = m*85 + grp[j];
        out = out.concat([(m>>>24)&255, (m>>>16)&255, (m>>>8)&255, m&255].slice(0, pad-1));
      }
      return new Uint8Array(out);
    }
    function inflateBytes(bytes, raw){
      return new Promise(function(resolve){
        try{
          var ds = new DecompressionStream(raw ? 'deflate-raw' : 'deflate');
          var st = new Blob([bytes]).stream().pipeThrough(ds);
          new Response(st).arrayBuffer().then(function(ab){ resolve(new Uint8Array(ab)); },
                                               function(){ resolve(null); });
        }catch(e){ resolve(null); }
      });
    }
    function pdfUnesc(x){
      return x.replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, function(_, c){
        if(c==='n') return '\n'; if(c==='r') return '\r'; if(c==='t') return '\t';
        if(c==='b') return '\b'; if(c==='f') return '\f';
        if(/^[0-7]+$/.test(c)) return String.fromCharCode(parseInt(c,8));
        return c;
      });
    }
    function pdfHex(h){
      h = h.replace(/[^0-9A-Fa-f]/g,'');
      var r = '';
      for(var i=0;i+1<h.length;i+=2) r += String.fromCharCode(parseInt(h.substr(i,2),16));
      return r;
    }
    /* 内容流 → 文本：靠 TJ 里的负偏移补空格，Td/TD/T* 换行 */
    function pdfOps(body){
      var re = /\(((?:\\.|[^\\()])*)\)|<([0-9A-Fa-f\s]+)>|\[|\]|[-+]?\d*\.?\d+|\bT[jJdD]\b|\bT\*\b|\bET\b/g;
      var m, line = '', lines = [], inArr = 0;
      while((m = re.exec(body))){
        var t = m[0];
        if(t === '['){ inArr++; continue; }
        if(t === ']'){ inArr = Math.max(0, inArr-1); continue; }
        if(m[1] !== undefined){ line += pdfUnesc(m[1]); continue; }
        if(m[2] !== undefined){ line += pdfHex(m[2]); continue; }
        if(/^[-+]?\d/.test(t)){
          if(inArr && parseFloat(t) <= -150) line += ' ';
          continue;
        }
        if(t === 'Td' || t === 'TD' || t === 'T*' || t === 'ET'){
          if(line.trim()) lines.push(line.trim());
          line = '';
        }
      }
      if(line.trim()) lines.push(line.trim());
      return lines.join('\n');
    }
    function pdfText(buf){
      var data = new Uint8Array(buf), s = u8ToStr(data), out = [], re = /stream\r?\n/g, m;
      var chain = Promise.resolve();
      function step(){
        m = re.exec(s);
        if(!m) return Promise.resolve();
        var start = m.index + m[0].length, end = s.indexOf('endstream', start);
        if(end < 0) return Promise.resolve();
        while(end > start && /[\r\n\s]/.test(s.charAt(end-1))) end--;   /* 压缩流尾部常带空行，不去掉会解压失败 */
        var ds = s.lastIndexOf('<<', m.index), dict = ds >= 0 ? s.slice(ds, m.index) : '';
        var bytes = data.subarray(start, end);
        if(/ASCII85Decode/.test(dict)) bytes = a85(bytes);
        if(/FlateDecode/.test(dict)){
          return inflateBytes(bytes, false).then(function(inf){
            if(inf){
              var body = u8ToStr(inf);
              if(/\bBT\b/.test(body) && /\bT[jJ]\b/.test(body)) out.push(pdfOps(body));
            }
            return step();
          });
        }
        var body2 = u8ToStr(bytes);
        if(/\bBT\b/.test(body2) && /\bT[jJ]\b/.test(body2)) out.push(pdfOps(body2));
        return step();
      }
      return chain.then(step).then(function(){ return out.join('\n'); });
    }
    function docxText(buf){
      var d = new Uint8Array(buf), n = d.length, eocd = -1, i;
      for(i=n-4;i>=Math.max(0, n-66000);i--){
        if(d[i]===0x50 && d[i+1]===0x4b && d[i+2]===0x05 && d[i+3]===0x06){ eocd = i; break; }
      }
      if(eocd < 0) return Promise.resolve('');
      var u16 = function(o){ return d[o] | (d[o+1]<<8); };
      var u32 = function(o){ return (d[o] | (d[o+1]<<8) | (d[o+2]<<16) | (d[o+3]<<24)) >>> 0; };
      var cnt = u16(eocd+10), p = u32(eocd+16), found = null;
      for(i=0;i<cnt;i++){
        if(u32(p) !== 0x02014b50) break;
        var method = u16(p+10), csize = u32(p+20), nameLen = u16(p+28),
            extraLen = u16(p+30), cmtLen = u16(p+32), loff = u32(p+42);
        var nm = u8ToStr(d.subarray(p+46, p+46+nameLen));
        if(nm === 'word/document.xml'){
          var lname = u16(loff+26), lextra = u16(loff+28), dstart = loff+30+lname+lextra;
          found = {method: method, bytes: d.subarray(dstart, dstart+csize)};
          break;
        }
        p += 46 + nameLen + extraLen + cmtLen;
      }
      if(!found) return Promise.resolve('');
      var readXml = function(bytes){
        var xml = u8ToStr(bytes);
        xml = xml.replace(/<w:tab\/>/g,' ').replace(/<w:br\/>/g,'\n').replace(/<\/w:p>/g,'\n').replace(/<[^>]+>/g,'');
        return xml.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&');
      };
      if(found.method === 0) return Promise.resolve(readXml(found.bytes));
      return inflateBytes(found.bytes, true).then(function(inf){ return inf ? readXml(inf) : ''; });
    }
    function nameFromFile(fn){
      var base = String(fn||'').replace(/\.[a-z0-9]+$/i,'');
      base = base.replace(/(resume|cv|selfuse|final|v\d+|\(\d+\))/gi,' ').replace(/[_\-\.]+/g,' ').trim();
      var parts = base.split(/\s+/).filter(function(x){ return /^[A-Za-z]{2,}$/.test(x); });
      if(!parts.length) return '';
      parts = parts.slice(0,2).map(function(w){
        return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
      });
      return parts.join(' ');
    }
    function parseResume(raw){
      var text = String(raw||'').replace(/\u0000/g,' ');
      var flat = text.replace(/\s+/g,' ');
      var lines = text.split('\n').map(function(x){ return x.replace(/\s+/g,' ').trim(); }).filter(Boolean);
      var out = {name:'',mail:'',school:'',major:'',cohort:'',visa:'',loc:'',type:'',roles:[],stack:[],salary:''};

      var em = flat.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
      if(em) out.mail = em[0];

      var bad = /^(resume|curriculum|vitae|profile|contact|cv)$/i;
      for(var i=0;i<Math.min(lines.length,6);i++){
        var t = lines[i].replace(/\([^)]*\)/g,' ').replace(/\s+/g,' ').trim();
        if(/@|\d/.test(t)) continue;
        var words = t.split(' ').filter(Boolean);
        if(words.length < 2 || words.length > 4) continue;
        if(words.some(function(w){ return bad.test(w); })) continue;
        if(!/^[A-Za-z.'\- ]+$/.test(t)) continue;
        out.name = words.map(function(w){
          return w.length > 1 ? (w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()) : w.toUpperCase();
        }).join(' ');
        break;
      }

      var schoolRe = /((?:University|College|Institute|School) of [A-Z][A-Za-z .]+|[A-Z][A-Za-z .]+ (?:University|College|Institute))/;
      var cleanSchool = function(v){
        return v.replace(/\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s*(\d{4})?[\s\S]*$/i,'')
                .replace(/[,\s]+$/,'').replace(/\s+/g,' ').trim();
      };
      var sm = null;
      for(i=0;i<lines.length;i++){
        if(/GPA|Bachelor|Master|B\.S\.|M\.S\./.test(lines[i])){
          var m1 = lines[i].match(schoolRe);
          if(m1){ sm = m1; break; }
        }
      }
      if(!sm){
        for(i=0;i<lines.length;i++){
          var m2 = lines[i].match(schoolRe);
          if(m2){ sm = m2; break; }
        }
      }
      if(sm) out.school = cleanSchool(sm[0]);

      var deg = flat.match(/(Master|Bachelor|Doctor|M\.S\.|B\.S\.|Ph\.D\.?)[^,\n]{0,70}/i);
      var major = '';
      if(deg){
        major = deg[0].split(/GPA|Sep\.|Aug\.|Jan\.|May|20\d\d/)[0].replace(/[|·,\s]+$/,'').replace(/\s+/g,' ').trim();
      }
      var gpa = flat.match(/GPA:?\s*([\d.]+)\s*\/\s*([\d.]+)/i);
      out.major = major ? (major + (gpa ? (' · GPA ' + gpa[1] + '/' + gpa[2]) : ''))
                        : (gpa ? ('GPA ' + gpa[1] + '/' + gpa[2]) : '');

      var year = 0, mon = 0;
      var eduBlock = (flat.match(/Education[\s\S]{0,500}/i) || [''])[0];
      var ym = [], rx = /(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s*(20\d\d)/gi, mm;
      while((mm = rx.exec(eduBlock))){ ym.push([mm[1], mm[2]]); }
      if(ym.length){
        ym.sort(function(a,b){ return (+b[1]) - (+a[1]); });
        year = +ym[0][1]; mon = MON_MAP[ym[0][0].slice(0,3).toLowerCase()] || 0;
      }
      if(!year){ var g2 = flat.match(/(20\d\d)\s*届/); if(g2) year = +g2[1]; }
      if(year) out.cohort = year + ' 届' + (mon ? (' · ' + mon + ' 月毕业') : '');

      if(/\bOPT\b|\bCPT\b/.test(flat)) out.visa = 'F-1 · OPT / STEM OPT 可用';
      else if(/H-?1B|sponsor/i.test(flat)) out.visa = '需要 sponsor';
      else if(/citizen|permanent resident|green card/i.test(flat)) out.visa = '无签证需求';

      for(i=0;i<CITY_RULES.length;i++){
        if(CITY_RULES[i][0].test(flat)){ out.loc = CITY_RULES[i][1]; break; }
      }
      if(!out.loc){
        var cm = flat.match(/([A-Z][a-z]+),\s*(BC|ON|QC|AB|NY|WA|MA|TX|IL|CO|GA|NC|VA|PA|NJ|CA)(?![a-z])/);
        if(cm) out.loc = cm[1] + ', ' + cm[2];
      }
      if(out.loc && /remote/i.test(flat)) out.loc += ' · 可远程';

      var startM = flat.match(/(?:available|start(?:ing)?|可入职)[^.]{0,24}(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)?[a-z]*\.?\s*(20\d\d)/i);
      out.type = 'Full-time' + (startM ? (' · ' + startM[2] + ' 年可入职') : '');

      ROLE_DICT.forEach(function(r){
        if(r[1].test(flat) && out.roles.indexOf(r[0]) < 0) out.roles.push(r[0]);
      });
      if(!out.roles.length && /software/i.test(flat)) out.roles = ['Software Engineer'];
      out.roles = out.roles.slice(0,4);

      SKILL_DICT.forEach(function(k){
        if(k[1].test(flat) && out.stack.indexOf(k[0]) < 0) out.stack.push(k[0]);
      });
      out.stack = out.stack.slice(0,14);

      out.count = Object.keys(out).filter(function(k){
        var v = out[k];
        return Array.isArray(v) ? v.length > 0 : !!v;
      }).length;
      return out;
    }

    function readResume(file){
      var name = String((file && file.name) || '').toLowerCase();
      var p;
      if(/\.(txt|md|json)$/.test(name)) p = file.text();
      else if(/\.pdf$/.test(name)) p = file.arrayBuffer().then(pdfText);
      else if(/\.docx$/.test(name)) p = file.arrayBuffer().then(docxText);
      else p = Promise.resolve('');
      return p.catch(function(){ return ''; }).then(function(text){
        var r = parseResume(text);
        if(!r.name && !r.mail && !r.stack.length){
          r.name = nameFromFile(file && file.name);
          r.count = r.name ? 1 : 0;
          r.weak = true;
        }
        return r;
      });
    }

  var meState = lsGet(K_ME, null);
  if(!meState){
    meState = { parsed:false, ver:ME_VER };
  }else if(meState.parsed && meState.ver !== ME_VER){
    /* 旧版本可能把演示资料保存成「已解析」；一次性丢弃，交给服务端画像重建 */
    meState = { parsed:false, ver:ME_VER };
    lsSet(K_ME, meState);
  }else if(meState.ver !== ME_VER){
    meState.ver = ME_VER;
    lsSet(K_ME, meState);
  }
  /* 服务端有简历画像时，用真实资料填充本机资料；用户已上传/改过的资料不覆盖 */
  if(window.LXR && LXR.meProfile && !meState.parsed){
    var meProfile = LXR.meProfile;
    meState = {
      parsed:true, ver:ME_VER, name:meProfile.name || '我的简历', at:Date.now(),
      fields:{ name:meProfile.name || '', mail:meProfile.mail || '', school:meProfile.school || '',
               major:meProfile.major || '', cohort:meProfile.cohort || '', visa:meProfile.visa || '',
               loc:meProfile.loc || '', type:meProfile.type || '', salary:'' },
      roles:(meProfile.roles || []).slice(), stack:(meProfile.stack || []).slice(),
      fieldsCount:meProfile.fieldsCount || 0, upd:meProfile.upd || '来自简历'
    };
    lsSet(K_ME, meState);
  }
  var meBusy = false;

  function avatarOf(name){
    var s = String(name||'').trim();
    if(!s) return '';
    if(/[\u4e00-\u9fa5]/.test(s)) return s.charAt(0);
    return s.charAt(0).toUpperCase();
  }
  /* 地点偏好 → 国家码：自动筛选要用 */
  var CC_RULES = [
    [/hong ?kong|香港/i,'HK'],
    [/纽约|new york|湾区|bay area|san francisco|seattle|austin|boston|los angeles|usa|u\.s\.|united states|美国|加州|西雅图/i,'US'],
    [/多伦多|toronto|vancouver|温哥华|canada|加拿大/i,'CA'],
    [/london|伦敦|united kingdom|\buk\b|英国/i,'GB'],
    [/singapore|新加坡/i,'SG'],
    [/tokyo|东京|japan|日本/i,'JP'],
    [/berlin|munich|germany|德国/i,'DE'],
    [/sydney|melbourne|australia|澳洲|澳大利亚/i,'AU'],
    [/taipei|台北|taiwan|台湾/i,'TW'],
    [/bangalore|bengaluru|india|印度/i,'IN'],
    [/shanghai|beijing|shenzhen|hangzhou|上海|北京|深圳|杭州|中国/i,'CN']
  ];
  function ccOf(loc){
    var s = String(loc||'');
    for(var i=0;i<CC_RULES.length;i++){ if(CC_RULES[i][0].test(s)) return CC_RULES[i][1]; }
    return 'US';
  }
  /* 缺口由字段实际状态算出来，不留死数据 */
  function gapsOf(d){
    var g = [];
    if(!d.salary)   g.push({t:'期望薪资', w:'推荐排序', k:'salary'});
    if(!d.modePref) g.push({t:'工作方式', w:'筛选预填', k:'modePref'});
    if(!d.metrics)  g.push({t:'项目指标', w:'ATS 打分项', k:'metrics'});
    return g;
  }

  function meData(){
    var d = {}, k;
    /* 空资料打底：没有画像/简历时所有身份字段都是空，绝不回落到演示身份 */
    for(k in ME_EMPTY){ if(ME_EMPTY.hasOwnProperty(k)) d[k] = ME_EMPTY[k]; }
    if(meState.roles && meState.roles.length) d.roles = meState.roles.slice();
    if(meState.stack && meState.stack.length) d.stack = meState.stack.slice();
    var ed = meState.fields || {};
    for(k in ed){ if(ed.hasOwnProperty(k)) d[k] = ed[k]; }
    if(meState.fieldsCount) d.fields = meState.fieldsCount;
    if(meState.upd) d.upd = meState.upd;
    d.salary   = d.salary   || '';
    d.modePref = d.modePref || '';
    d.av = avatarOf(d.name) || d.av;
    d.cc = ccOf(d.loc);
    d.atsRuns = 0;
    Object.keys(REAL_ATS || {}).forEach(function(){ d.atsRuns++; });
    QUE.ats.forEach(function(x){ if(x.s === 'done') d.atsRuns++; });
    d.gaps = gapsOf(d);
    var filled = !!(d.name || d.mail || d.school || d.major || d.cohort || d.visa || d.loc || d.type
      || (d.roles && d.roles.length) || (d.stack && d.stack.length));
    d.pct = filled ? Math.max(60, 100 - d.gaps.length * 7 - (d.gaps.length ? 1 : 0)) : 0;
    d.filled = filled;
    return d;
  }

  function chipsHTML(list, kind){
    var out = list.map(function(t, i){
      return '<span class="mtag rem">' + esc(t) +
        '<button class="x" data-rm="' + kind + '" data-i="' + i + '" aria-label="移除">×</button></span>';
    }).join('');
    return out + '<button class="mtag add" data-add="' + kind + '">+ 添加</button>';
  }

  var ME_FIELDS = {meName:'name', meSchool:'school', meMajor:'major', meCohort:'cohort',
    meVisa:'visa', meLoc:'loc', meType:'type', meSalary:'salary', meModePref:'modePref'};

  function paintMe(){
    var d = meData();
    $('#meAv').textContent = d.av;
    $('#meMail').textContent = d.mail;
    var mailTag = $('#meMailTag');
    if(mailTag) mailTag.hidden = !d.mail;
    var setMail = $('#setMail');
    if(setMail) setMail.textContent = d.mail || '未登录';
    var emptyHint = $('#meEmptyHint');
    if(emptyHint) emptyHint.hidden = d.filled;
    Object.keys(ME_FIELDS).forEach(function(id){
      var el = document.getElementById(id); if(!el) return;
      if(el.getAttribute('data-editing') === '1') return;   /* 正在输入就别覆盖 */
      var v = d[ME_FIELDS[id]];
      el.textContent = v || '未填写';
      el.classList.toggle('is-empty', !v);
      el.title = v ? '点击修改' : '点击填写';
    });
    $('#meRoles').innerHTML = chipsHTML(d.roles, 'roles');
    $('#meStack').innerHTML = chipsHTML(d.stack, 'stack');
    $('#mePct').textContent = d.pct + '%';
    if(d.gaps.length){
      $('#meGapHint').textContent = '还差 ' + d.gaps.length + ' 项 · 补齐后 ATS 评分预计 +' + (d.gaps.length * 2);
      $('#meGaps').innerHTML = d.gaps.map(function(g){
        return '<li><i class="bar2"></i><span>' + esc(g.t) + '</span><span class="why">' + esc(g.w) +
               '</span><a class="go" href="#" data-gap="' + esc(g.k) + '">去补</a></li>';
      }).join('');
    }else{
      $('#meGapHint').textContent = '资料齐了，推荐与出题都按这一版走';
      $('#meGaps').innerHTML = '<li class="allset">没有缺口了，ATS 与 Mock 都会用这一版</li>';
    }
    var ring = $('#meRing');
    if(ring) ring.setAttribute('stroke-dashoffset', (138.2 * (1 - d.pct / 100)).toFixed(1));
    $('#meFlowAts').textContent = d.fields;
    $('#mePillAts').textContent = 'ATS ' + d.atsRuns + '×';
    $('#meUpd').textContent = d.upd;
    $('#meFlowJobs').textContent = JOBS.length;
    /* 侧栏用户卡跟着走：资料就是这个人 */
    var su = $('.suser');
    if(su){
      var av = su.querySelector('.av'), nm = su.querySelector('.nm'), em = su.querySelector('.em');
      if(av) av.textContent = d.av;
      if(nm) nm.textContent = d.name || '未填写';
      if(em) em.textContent = d.mail || '还没有简历';
    }
  }

  /* ---------- 字段就地编辑 ---------- */
  function normSalary(v){
    var m = String(v).replace(/[, ]/g, '').match(/^\$?(\d+(?:\.\d+)?)[kK]?$/);
    if(m) return '$' + Math.round(parseFloat(m[1])) + 'K / yr';
    return v;
  }
  function normModePref(v){
    var t = String(v).toLowerCase();
    if(/remote|远程/.test(t)) return 'Remote';
    if(/hybrid|混合/.test(t)) return 'Hybrid';
    if(/onsite|on-site|office|坐班|现场/.test(t)) return 'Onsite';
    if(/any|不限|都可以/.test(t)) return '不限';
    return v;
  }
  function setMeField(k, v){
    if(k === 'salary')   v = normSalary(v);
    if(k === 'modePref') v = normModePref(v);
    meState.fields = meState.fields || {};
    if(v) meState.fields[k] = v; else delete meState.fields[k];
    lsSet(K_ME, meState);
    paintMe();
    /* 自动筛选还开着的时候，改这几个字段要让岗位列表跟着变 */
    if(S.auto){
      var d = meData();
      if(k === 'salary')   S.payMin = salaryK(d.salary);
      if(k === 'modePref') S.mode = (d.modePref && d.modePref !== '不限' && normMode(d.modePref)) ? [normMode(d.modePref)] : [];
      if(k === 'loc')      S.region = FL.region[d.cc] ? [d.cc] : [];
      renderJobs();
    }
  }
  function startFieldEdit(el){
    if(!el || el.getAttribute('data-editing') === '1') return;
    var k = el.getAttribute('data-edit'), d = meData(), cur = d[k] || '';
    var hint = k === 'salary' ? '例如 120 或 $120K / yr'
             : k === 'modePref' ? 'Remote / Hybrid / Onsite / 不限'
             : '未填写';
    var box = document.createElement('input');
    box.type = 'text';
    box.className = 'finline';
    box.value = cur;
    box.placeholder = hint;
    box.setAttribute('aria-label', '编辑' + (el.getAttribute('title') || ''));
    el.setAttribute('data-editing', '1');
    el.textContent = '';
    el.appendChild(box);
    box.focus(); box.select();
    var closed = false;
    function fin(save){
      if(closed) return; closed = true;
      var v = box.value.trim();
      el.removeAttribute('data-editing');
      if(save && v !== cur) setMeField(k, v);
      else paintMe();
    }
    box.addEventListener('keydown', function(e){
      if(e.key === 'Enter'){ e.preventDefault(); fin(true); }
      else if(e.key === 'Escape'){ e.preventDefault(); fin(false); }
    });
    box.addEventListener('blur', function(){ fin(true); });
  }

  /* ---------- 简历字段 → 岗位筛选 ---------- */
  function fnFromRoles(roles){
    var out = [];
    (roles||[]).forEach(function(r){
      var t = String(r).toLowerCase(), f;
      if(/data|analytic|\bbi\b|warehouse/.test(t)) f = 'Data';
      else if(/machine learning|\bml\b|\bai\b|research|nlp|vision/.test(t)) f = 'AI';
      else if(/platform|infra|devops|\bsre\b|cloud|reliability|security/.test(t)) f = 'Infra';
      else if(/product|design|\bux\b|\bui\b/.test(t)) f = 'Product';
      else f = 'Software';
      if(out.indexOf(f) < 0) out.push(f);
    });
    return out.filter(function(f){ return FL.fn[f]; });
  }
  function levelsFromCohort(c){
    var m = String(c||'').match(/(20\d\d)/), y = m ? +m[1] : 0;
    var now = new Date().getFullYear();
    if(!y || y <= now + 1) return ['New Grad','Entry'];
    return ['Entry','Mid'];
  }
  function salaryK(s){
    if(!s) return 0;
    var m = String(s).replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
    if(!m) return 0;
    var n = parseFloat(m[1]);
    if(!n) return 0;
    return n < 1000 ? Math.round(n) : Math.round(n / 1000);
  }
  function shortFilterText(){
    var p = [];
    if(S.region.length) p.push(FL.region[S.region[0]] || S.region[0]);
    if(S.fn.length)     p.push(FL.fn[S.fn[0]] + (S.fn.length > 1 ? ' 等' : ''));
    if(S.level.length)  p.push(FL.level[S.level[0]]);
    if(S.payMin || S.payMax) p.push(payRangeText());
    return p.join(' · ');
  }
  function applyResumeFilters(d, silent){
    S.q = ''; var qi = $('#q'); if(qi) qi.value = '';
    S.tab = 'all'; S.sort = 'new'; S.page = 1; S.postMin = 0; S.postMax = 0;
    S.region = (d.loc && d.cc && FL.region[d.cc]) ? [d.cc] : [];
    S.fn     = fnFromRoles(d.roles);
    S.level  = levelsFromCohort(d.cohort);
    S.mode   = d.modePref && d.modePref !== '不限' && normMode(d.modePref) ? [normMode(d.modePref)] : [];
    S.skills = (d.stack||[]).filter(function(s){ return FL.skills[s]; }).slice(0, 3);
    S.payMin = salaryK(d.salary); S.payMax = 0;
    /* 条件太窄会直接筛空：按影响从小到大逐层放宽，保证简历一上传就有岗位可看 */
    S.regionLoose = false;
    if(jobFiltered().length < 3 && S.skills.length) S.skills = [];
    if(jobFiltered().length < 3 && S.level.length > 1) S.level = [S.level[0]];
    if(jobFiltered().length === 0 && S.level.length) S.level = [];
    if(jobFiltered().length === 0 && S.fn.length) S.fn = [];
    if(jobFiltered().length === 0 && S.region.length){ S.region = []; S.regionLoose = true; }
    S.auto = true;
    renderJobs();
    if(!silent){
      toast(S.regionLoose
        ? '这份简历的意向地区暂时没有对口岗位，已放宽地区、只按方向匹配'
        : '已按简历设定筛选：' + shortFilterText());
    }
  }
  function normMode(s){
    var t = String(s||'').toLowerCase();
    if(/remote|远程/.test(t)) return 'Remote';
    if(/hybrid|混合/.test(t)) return 'Hybrid';
    if(/onsite|on-site|office|坐班|现场/.test(t)) return 'Onsite';
    return '';
  }

  function askAddTag(kind){
    var d = meData();
    var isStack = kind === 'stack';
    openFm({
      badge: isStack ? '技术栈' : '目标岗位',
      title: isStack ? '加一个技术栈' : '加一个目标岗位',
      note: 'ATS 匹配和 Mock 出题都会读这一项。',
      body: '<input class="fmin" id="fmInput" placeholder="' + (isStack ? '例如 Go / Spark' : '例如 Backend Engineer') + '">',
      okText: '添加',
      onOk: function(v){
        v = (v || '').trim();
        if(!v){ toast('名字不能为空'); return; }
        var arr = isStack ? d.stack : d.roles;
        var dup = arr.some(function(x){ return x.toLowerCase() === v.toLowerCase(); });
        if(dup){ toast('已经在列表里了'); return; }
        arr.push(v);
        meState[isStack ? 'stack' : 'roles'] = arr;
        lsSet(K_ME, meState);
        closeFm(); paintMe();
        toast('已添加「' + v + '」');
      }
    });
  }

  function meChipsClick(e){
    var add = e.target.closest('[data-add]');
    if(add){ askAddTag(add.getAttribute('data-add')); return; }
    var rm = e.target.closest('[data-rm]');
    if(!rm) return;
    var kind = rm.getAttribute('data-rm'), i = +rm.getAttribute('data-i');
    var d = meData();
    var arr = kind === 'stack' ? d.stack : d.roles;
    var name = arr[i];
    if(!name) return;
    arr.splice(i, 1);
    meState[kind] = arr;
    lsSet(K_ME, meState);
    paintMe();
    toast('已移除「' + name + '」');
  }

  function upShowDone(name, ext, took, count, weak){
      $('#upExt').textContent = ext;
      $('#upName').textContent = name;
      $('#upSum').textContent = count ? ('识别出 ' + count + ' 个字段') : '没读到文字';
      $('#upTime').textContent = weak ? '仅识别到文件名' : (took ? ('用时 ' + took + 's') : '已存入资料');
      $('#upDone').hidden = false;
    }

    /* 上传入口：优先真实上传解析，服务端不可用（本地只读）时回退本机解析 */
    function upRun(name, file){
      if(meBusy) return;
      if(file && window.LXR && LXR.uploadResume){
        upRunServer(name, file);
        return;
      }
      upRunLocal(name, file);
    }

    /* 上传 → 本地解析 → 写入资料 → 重算筛选与匹配度 */
    function upRunLocal(name, file){
      if(meBusy) return;
      meBusy = true;
      var low = String(name || '');
      var ext = /\.docx$/i.test(low) ? 'DOCX' : (/\.doc$/i.test(low) ? 'DOC' : (/\.txt$/i.test(low) ? 'TXT' : 'PDF'));
      $('#upAct').hidden = true;
      $('#upDone').hidden = true;
      $('#upSteps').hidden = false;
      var steps = $$('#upSteps .stp');
      steps.forEach(function(s){ s.className = 'stp'; });
      var t0 = Date.now(), i = 0, animDone = false, parsed = null;

      function apply(){
        var r = parsed || {};
        meState = {
          parsed:true, ver:ME_VER, name:name, at:Date.now(),
          fields:{ name:r.name||'', mail:r.mail||'', school:r.school||'', major:r.major||'',
                   cohort:r.cohort||'', visa:r.visa||'', loc:r.loc||'', type:r.type||'', salary:'' },
          roles:(r.roles||[]).slice(), stack:(r.stack||[]).slice(),
          fieldsCount:r.count||0, upd:'刚刚从简历更新'
        };
        lsSet(K_ME, meState);
        $('#upSteps').hidden = true;
        $('#upAct').hidden = false;
        upShowDone(name, ext, ((Date.now() - t0) / 1000).toFixed(1), r.count || 0, r.weak);
        paintMe();
        applyResumeFilters(meData());
        if(r.weak) toast('这份文件读不出文字，只认出文件名，其余字段可以手动补');
        meBusy = false;
      }
      function tick(){
        if(i > 0) steps[i - 1].className = 'stp done';
        if(i >= steps.length){ animDone = true; if(parsed) apply(); return; }
        steps[i].className = 'stp on';
        i++;
        setTimeout(tick, 320 + Math.round(Math.random() * 120));
      }
      tick();

      readResume(file).then(function(r){
        parsed = r;
        if(animDone) apply();
      }).catch(function(){
        parsed = {name:nameFromFile(name), count:0, weak:true, roles:[], stack:[]};
        if(animDone) apply();
      });
    }

    /* 真实上传：POST /api/resume → 轮询解析状态 → 写回资料 */
    function upRunServer(name, file){
      meBusy = true;
      var ext = /\.docx$/i.test(name) ? 'DOCX' : (/\.doc$/i.test(name) ? 'DOC' : (/\.txt$/i.test(name) ? 'TXT' : 'PDF'));
      $('#upAct').hidden = true;
      $('#upDone').hidden = true;
      $('#upSteps').hidden = false;
      var steps = $$('#upSteps .stp');
      steps.forEach(function(s){ s.className = 'stp'; });
      var t0 = Date.now();
      function stepOn(i){
        steps.forEach(function(s, idx){ if(idx < i) s.className = 'stp done'; });
        if(steps[i]) steps[i].className = 'stp on';
      }
      stepOn(0);
      LXR.uploadResume(file).then(function(resume){
        stepOn(1);
        return LXR.waitForResume(resume.id, function(status){
          if(status === 'extracting_profile') stepOn(2);
          else if(status === 'deriving_segmentation' || status === 'needs_confirmation') stepOn(3);
        });
      }).then(function(resume){
        var r = LXR.mapResumeFacts(resume);
        meState = {
          parsed:true, ver:ME_VER, name:name, at:Date.now(),
          fields:{ name:r.name||'', mail:r.mail||'', school:r.school||'', major:r.major||'',
                   cohort:r.cohort||'', visa:r.visa||'', loc:r.loc||'', type:r.type||'', salary:'' },
          roles:(r.roles||[]).slice(), stack:(r.stack||[]).slice(),
          fieldsCount:r.count||0, upd:'刚刚从简历更新'
        };
        lsSet(K_ME, meState);
        steps.forEach(function(s){ s.className = 'stp done'; });
        $('#upSteps').hidden = true;
        $('#upAct').hidden = false;
        upShowDone(name, ext, ((Date.now() - t0) / 1000).toFixed(1), r.count || 0, false);
        paintMe();
        applyResumeFilters(meData());
        reloadResumeList();
        meBusy = false;
        if(LXR.refreshCredits) LXR.refreshCredits().then(function(c){ applyCredits(c); });
        toast('简历已上传并解析完成');
      }).catch(function(error){
        meBusy = false;
        var isLocal = location.hostname==='localhost' || location.hostname==='127.0.0.1';
        if(isLocal && error.status === 500){
          toast('本地只读：已改用本机解析');
          upRunLocal(name, file);
          return;
        }
        $('#upSteps').hidden = true;
        $('#upAct').hidden = false;
        toast('上传失败：' + (error.status ? 'HTTP ' + error.status : (error.message || '请稍后重试')));
      });
    }

    function reloadResumeList(){
      if(!window.LXR || !LXR.resumes) return;
      LXR.resumes().then(function(items){
        resData = { folders:[{id:'f0',name:'默认'}], items:items };
        if(!resData.items.some(function(it){ return it.id === resCur; })){
          resCur = resData.items.length ? resData.items[0].id : '';
        }
        lsSet(K_RES, resData); lsSet(K_RES_CUR, resCur);
        renderRes();
      }).catch(function(){});
    }

  function initMe(){
    paintMe();
    if(meState.parsed){
      var nm = meState.name || '简历';
      var ex = /\.docx$/i.test(nm) ? 'DOCX' : (/\.doc$/i.test(nm) ? 'DOC' : 'PDF');
      upShowDone(nm, ex, '', meState.fieldsCount || 0, false);
    }
    $('#upPick').addEventListener('click', function(){ $('#upFile').click(); });
    $('#upFile').addEventListener('change', function(e){
      var f = e.target.files && e.target.files[0];
      if(f) upRun(f.name, f);
      e.target.value = '';
    });
    $('#upReset').addEventListener('click', function(){
      meState = { parsed:false, ver:ME_VER };
      lsSet(K_ME, meState);
      $('#upDone').hidden = true;
      $('#upSteps').hidden = true;
      $('#upAct').hidden = false;
      if(S.auto) clearFilters();
      if(S.sort === 'match') S.sort = 'new';
      renderJobs();
      paintMe();
      toast('已还原到上传前的资料');
      return;
    });
    var card = $('#upCard');
    ['dragenter','dragover'].forEach(function(ev){
      card.addEventListener(ev, function(e){ e.preventDefault(); card.classList.add('drop'); });
    });
    ['dragleave','dragend'].forEach(function(ev){
      card.addEventListener(ev, function(e){ e.preventDefault(); card.classList.remove('drop'); });
    });
    card.addEventListener('drop', function(e){
      e.preventDefault(); card.classList.remove('drop');
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if(f) upRun(f.name, f);
    });
    $('#meRoles').addEventListener('click', meChipsClick);
    $('#meStack').addEventListener('click', meChipsClick);
    /* 每个字段都能点开就地改 */
    $$('#v-me [data-edit]').forEach(function(el){
      el.addEventListener('click', function(){ startFieldEdit(el); });
    });
    /* 缺口里的「去补」直接跳到对应字段 */
    $('#meGaps').addEventListener('click', function(e){
      var go = e.target.closest('[data-gap]');
      if(!go) return;
      e.preventDefault();
      var k = go.getAttribute('data-gap');
      if(k === 'metrics'){
        openFm({
          badge:'ATS 打分项',
          title:'补一条能量化的项目指标',
          note:'带数字的描述在 ATS 里权重更高，写一条就够。',
          body:'<input class="fmin" id="fmInput" placeholder="例如 把 p95 延迟从 820ms 降到 210ms">',
          okText:'保存',
          onOk:function(v){
            v = (v||'').trim();
            if(!v){ toast('先写一句再保存'); return; }
            meState.fields = meState.fields || {};
            meState.fields.metrics = true;
            meState.fields.metricText = v;
            lsSet(K_ME, meState);
            closeFm(); paintMe();
            toast('已记录，ATS 评分 +2');
          }
        });
        return;
      }
      var el = document.querySelector('#v-me [data-edit="' + k + '"]');
      if(el){
        startFieldEdit(el);
        el.scrollIntoView({ block:'center', behavior:'smooth' });
      }
    });
  }

  /* ==================================================== 筛选浮层 */
  var popFor = null;
  function openPop(chip){
    var f = chip.dataset.f, pop = $('#pop'), r = chip.getBoundingClientRect();
    popFor = f;
    var keys = Object.keys(FL[f]);
    var counts = {};
    JOBS.forEach(function(j){ counts[j[f]] = (counts[j[f]]||0)+1; });
    var opts = keys.map(function(v){
      return '<button data-opt="'+v+'" class="'+(S[f]===v?'on':'')+'">'+FL[f][v]+'<span class="c">'+(counts[v]||0)+'</span></button>';
    }).join('');
    pop.innerHTML = '<button data-opt="" class="'+(!S[f]?'on':'')+'">全部<span class="c">'+JOBS.length+'</span></button><div class="sep"></div><div class="poplist">'+opts+'</div>';
    pop.classList.add('on');

    var w = pop.offsetWidth, h = pop.offsetHeight;
    var left = Math.max(12, Math.min(Math.round(r.left), window.innerWidth - w - 12));
    var top = r.bottom + 6;
    if(top + h > window.innerHeight - 10) top = Math.max(10, r.top - h - 6);
    pop.style.left = left + 'px';
    pop.style.top = Math.max(10, Math.min(top, window.innerHeight - h - 10)) + 'px';

    var lst = pop.querySelector('.poplist');
    var sel = lst && lst.querySelector('button.on');
    if(lst && sel) lst.scrollTop = Math.max(0, sel.offsetTop - 68);
  }

  /* ==================================================== 文件夹拖拽排序 */
  var fDragId = null;
  function chipOf(el){ return el && el.closest ? el.closest('#foldBar [data-rf]') : null; }
  function clearDragMarks(){
    [].slice.call(document.querySelectorAll('#foldBar .dragging, #foldBar .drop-hover')).forEach(function(x){ x.classList.remove('dragging','drop-hover'); });
  }
  document.addEventListener('dragstart', function(e){
    var chip = chipOf(e.target);
    if(!chip || !chip.dataset.rf || chip.dataset.rf===':ats') return;
    fDragId = chip.dataset.rf;
    chip.classList.add('dragging');
    try{ e.dataTransfer.setData('text/plain', fDragId); e.dataTransfer.effectAllowed = 'move'; }catch(err){}
  });
  document.addEventListener('dragover', function(e){
    if(!fDragId) return;
    var chip = chipOf(e.target);
    if(!chip || !chip.dataset.rf || chip.dataset.rf===':ats' || chip.dataset.rf===fDragId) return;
    e.preventDefault();
    try{ e.dataTransfer.dropEffect = 'move'; }catch(err){}
    [].slice.call(document.querySelectorAll('#foldBar .drop-hover')).forEach(function(x){ x.classList.remove('drop-hover'); });
    chip.classList.add('drop-hover');
  });
  document.addEventListener('dragleave', function(e){
    var chip = chipOf(e.target);
    if(chip) chip.classList.remove('drop-hover');
  });
  document.addEventListener('drop', function(e){
    if(!fDragId) return;
    var chip = chipOf(e.target);
    if(!chip || !chip.dataset.rf || chip.dataset.rf===':ats' || chip.dataset.rf===fDragId){ fDragId = null; clearDragMarks(); return; }
    e.preventDefault();
    var r = chip.getBoundingClientRect();
    moveFolderOrder(fDragId, chip.dataset.rf, e.clientX > r.left + r.width/2);
    fDragId = null;
    clearDragMarks();
  });
  document.addEventListener('dragend', function(){ fDragId = null; clearDragMarks(); });

  /* ==================================================== 事件 */
  document.addEventListener('click', function(e){
    var qseg = e.target.closest('[data-qseg]');
    if(qseg){
      var qt = qseg.dataset.qseg, sg = qseg.dataset.sg;
      if(qTab[qt] !== sg){ qTab[qt] = sg; renderQueue(qt); }
      var sc = document.getElementById(qt==='ats'?'atsScroll':'mockScroll');
      if(sc) sc.scrollTop = 0;
      return;
    }
    if(e.target.closest('#visaFriendly')){ setVisa(!S.visa); return; }
    /* ---- 筛选 ---- */
    if(e.target.closest('#fEdit') || e.target.closest('#fMore')){ openFilters(); return; }
    if(e.target.closest('#autoEdit')){ openFilters(); return; }
    if(e.target.closest('#autoClear')){ clearFilters(); toast('已清空筛选，回到全部岗位'); return; }
    var frmChip = e.target.closest('[data-frm]');
    if(frmChip){ toggleFilter(frmChip.dataset.frm, frmChip.dataset.fv); return; }
    var fOpt = e.target.closest('[data-fs]');
    if(fOpt){ if(!fOpt.disabled) toggleFilter(fOpt.dataset.fs, fOpt.dataset.fv); return; }
    if(e.target.closest('[data-loose]')){ toggleFilter('loose'); return; }
    if(e.target.closest('#fDone')){ closeFilters(); return; }
    if(e.target.closest('[data-fclose]')){ closeFilters(); return; }
    if(e.target.closest('#fClear')){ clearFilters(true); return; }
    var qpg = e.target.closest('[data-qpage]');
    if(qpg){
      var pt = qpg.dataset.qpage, pd = parseInt(qpg.dataset.pd,10) || 0;
      var sg2 = qTab[pt] || 'wait';
      qPage[pt][sg2] = (qPage[pt][sg2] || 1) + pd;
      renderQueue(pt);
      var sc2 = document.getElementById(pt==='ats'?'atsScroll':'mockScroll');
      if(sc2) sc2.scrollTop = 0;
      return;
    }
    var cvt = e.target.closest('[data-cvh]');
    if(cvt){ toggleChange(parseInt(cvt.dataset.cvh,10)); return; }
    var dvc = e.target.closest('[data-dvclose]');
    if(dvc){ closeDirty(); return; }
    if(e.target.closest('[data-dvkeep]')){ keepOrigOpt(); return; }
    if(e.target.closest('[data-dvsave]')){ closeDirty(); openResSave(); return; }
    var cvd = e.target.closest('[data-cvdiscard]');
    if(cvd){ discardOpt(); return; }
    var cvs = e.target.closest('[data-cvsave]');
    if(cvs){ if(atsOpt && atsOpt.real) saveRealOpt(); else openResSave(); return; }
    var svf = e.target.closest('[data-svf]');
    if(svf){ svFolder = svf.dataset.svf; renderSvFold(); return; }
    var svc = e.target.closest('[data-svclose]');
    if(svc){ closeSv(); return; }
    var svo = e.target.closest('[data-svok]');
    if(svo){ doResSave(); return; }

    var t = e.target.closest('[data-go]');
    if(t){ e.preventDefault(); go(t.dataset.go); return; }

    /* ---- AI 选岗 ---- */
    var mstart = e.target.closest('[data-mstart]');
    if(mstart){ if(!mstart.disabled) startMatch(); return; }
    if(e.target.closest('[data-mcancel]')){ cancelMatch(); return; }
    var mexpl = e.target.closest('[data-mexplain]');
    if(mexpl){ if(!mexpl.disabled) explainMatchPending(); return; }
    var mretry = e.target.closest('[data-mretry]');
    if(mretry){ startMatch(); return; }
    var mf = e.target.closest('[data-mf]');
    if(mf){ toggleMatchFilter(mf.dataset.mf, mf.dataset.mv); return; }
    var mbrk = e.target.closest('[data-mbrk]');
    if(mbrk){
      var mbid = String(mbrk.dataset.mbrk);
      MATCH.open[mbid] = !MATCH.open[mbid];
      renderMatchResults();
      return;
    }
    var mfav = e.target.closest('[data-mfav]');
    if(mfav){ matchToggleSave(mfav); return; }
    var mats = e.target.closest('[data-mats]');
    if(mats){ matchQueue('ats', mats); return; }
    var mmock = e.target.closest('[data-mmock]');
    if(mmock){ matchQueue('mock', mmock); return; }
    var mopen = e.target.closest('[data-mopen]');
    if(mopen){ openJob(mopen.dataset.mopen, mopen); return; }

    var more = e.target.closest('[data-more]');
    if(more){
      if(more.disabled) return;
      more.disabled = true;
      more.textContent = '加载中…';
      LXR.loadMore().then(function(res){
        if(!res || !res.added) toast('没有更多岗位了');
        renderJobs();
      }).catch(function(){
        toast('加载失败，请重试');
        renderJobs();
      });
      return;
    }

    var save = e.target.closest('[data-save]');
    if(save){
      toggleSaved(save.dataset.save);
      return;
    }

    var ats = e.target.closest('[data-ats]');
    if(ats){
      var ak = ats.dataset.ats;
      if(offJobs.has(ak) && !ats.classList.contains('done')){ toast('该岗位已下线，不能再做 ATS 优化'); return; }
      if(ats.classList.contains('done')){ go('ats'); openRunner('ats', ak); }
      else { openAsk('ats', ak); }
      return;
    }

    var mck = e.target.closest('[data-mock]');
    if(mck){
      var mk = mck.dataset.mock;
      if(offJobs.has(mk) && !isDone('mock', mk)){ toast('该岗位已下线，不能再做 AI Mock'); return; }
      if(isDone('mock', mk)){ go('mock'); openRunner('mock', mk); }
      else { openAsk('mock', mk); }
      return;
    }

    /* ---- 岗位详情抽屉 ---- */
    if(e.target.closest('[data-jdclose]')){ closeJob(); return; }
    if(e.target.closest('[data-jdretry]')){ reloadJobDetail(); return; }
    var jdSave = e.target.closest('[data-jdsave]');
    if(jdSave){
      if(!jobCtx || !jobCtx.k) return;
      toggleSaved(jobCtx.k, function(next){
        var btn = $('#jobDlg [data-jdsave]');
        if(!btn) return;
        btn.classList.toggle('on', next);
        btn.setAttribute('aria-pressed', next ? 'true' : 'false');
        var lbl = btn.querySelector('span');
        if(lbl) lbl.textContent = next ? '已收藏' : '收藏';
      }, jobCtx.id);
      return;
    }
    if(e.target.closest('[data-jdapply]')){
      if(!jobCtx) return;
      var popup = window.open('/api/jobs/' + encodeURIComponent(jobCtx.id) + '/open', '_blank');
      if(popup){ try{ popup.opener = null; }catch(err){} }
      else toast('浏览器拦截了新窗口，请允许弹窗后重试');
      return;
    }
    if(e.target.closest('[data-jdats]')){
      if(!jobCtx || !jobCtx.k) return;
      var jdAtsK = jobCtx.k;
      closeJob();
      if(isDone('ats', jdAtsK)){ go('ats'); openRunner('ats', jdAtsK); }
      else { openAsk('ats', jdAtsK); }
      return;
    }
    if(e.target.closest('[data-jdmock]')){
      if(!jobCtx || !jobCtx.k) return;
      var jdMockK = jobCtx.k;
      closeJob();
      if(isDone('mock', jdMockK)){ go('mock'); openRunner('mock', jdMockK); }
      else { openAsk('mock', jdMockK); }
      return;
    }
    if(e.target.closest('[data-jdresume]')){ closeJob(); go('resume'); return; }
    var jdSim = e.target.closest('[data-jdsim]');
    if(jdSim){
      /* 同一抽屉内切换：openJob 会 abort 旧请求并整块重渲染（滚动回到顶部） */
      var jdSimFrom = jobCtx ? jobCtx.trigger : null;
      openJob(jdSim.dataset.jdsim, jdSimFrom || jdSim);
      return;
    }
    var openCard = e.target.closest('[data-open]');
    if(openCard && openCard.dataset.open && !e.target.closest('button,a')){
      openJob(openCard.dataset.open, openCard);
      return;
    }

    var pgBtn = e.target.closest('#pager [data-pg]');
    if(pgBtn && !pgBtn.disabled){
      var pv = pgBtn.dataset.pg;
      var totalP = Math.max(1, Math.ceil(jobFiltered().length / PER));
      if(pv==='prev') S.page = Math.max(1, S.page-1);
      else if(pv==='next') S.page = Math.min(totalP, S.page+1);
      else S.page = Math.max(1, Math.min(totalP, parseInt(pv,10)||1));
      renderJobs();
      var vj = $('#v-jobs');
      if(vj) window.scrollTo({ top: vj.offsetTop - 24, behavior:'smooth' });
      return;
    }

    var seg = e.target.closest('#seg button');
    if(seg){ S.tab = seg.dataset.tab; renderJobs(); return; }

    var run = e.target.closest('[data-run]');
    if(run){
      var rt = run.dataset.run, rk = run.dataset.k;
      if(offJobs.has(rk) && !isDone(rt, rk)){ toast('该岗位已下线，这个入口暂时不可用'); return; }
      if(rt==='ats'){
        if(isDone('ats', rk)){ go('ats'); openRunner('ats', rk); }
        else { startOpt(rk); }
      } else {
        if(!isDone(rt, rk)){
          if(!markDone(rt, rk)) return;
          toast('已开始 AI Mock，正在出题');
        }
        go(rt); openRunner(rt, rk);
      }
      renderJobs();
      return;
    }

    var del = e.target.closest('[data-del]');
    if(del){
      var dtype = del.dataset.del, dk = del.dataset.k;
      var dit = qItemOf(dtype, dk);
      var hasHist = (dit && dit.h && dit.h.length) || isDone(dtype, dk);
      if(hasHist){ openDel(dtype, dk); return; }
      doRemove(dtype, dk, false);
      return;
    }

    var dtg = e.target.closest('[data-dtoggle]');
    if(dtg){ var dty = dtg.dataset.dtoggle; dOpen[dty] = !dOpen[dty]; renderQueue(dty); return; }

    var otg = e.target.closest('[data-otoggle]');
    if(otg){ var oty = otg.dataset.otoggle; oOpen[oty] = !oOpen[oty]; renderQueue(oty); return; }

    var dmo = e.target.closest('[data-dmore]');
    if(dmo){ dAll[dmo.dataset.dmore] = true; renderQueue(dmo.dataset.dmore); return; }

    var rr = e.target.closest('[data-rerun]');
    if(rr){
      var rrT = rr.dataset.rerun, rrK = rr.dataset.k;
      if(offJobs.has(rrK)){ toast('该岗位已下线，不能再重跑'); return; }
      if(rrT==='mock'){ openSim(rrK); return; }   /* Mock 重跑 = 进模拟间，答完再记一条 */
      if(rrT==='ats'){ startOpt(rrK); return; }
      resetDone(rrT, rrK);                 /* 先回到待处理，历史记录保留 */
      if(!markDone(rrT, rrK)) { renderQueue(rrT); return; }   /* 生成新快照，同时扣分 */
      go(rrT); openRunner(rrT, rrK); renderJobs();
      toast(rrT==='ats' ? '已按最新一版重跑，ATS 记一条新记录' : '已重新出题，Mock 记一条新记录');
      return;
    }

    var back = e.target.closest('[data-back]');
    if(back){ requestExit(back.dataset.back); return; }

    var mbtn = e.target.closest('[data-mockres]');
    if(mbtn && !mbtn.disabled){
      var mk = mbtn.dataset.mockres, next = !mbtn.classList.contains('on');
      setUseAts(mk, next);
      openRunner('mock', mk);
      toast(next ? '已改用 ATS 优化版简历出题' : '已改回原始简历出题');
      return;
    }

    var redo = e.target.closest('[data-redo]');
    if(redo){
      var rtype = redo.dataset.redo, rk2 = redo.dataset.k;
      if(offJobs.has(rk2)){ toast('该岗位已下线，不能再重新模拟'); return; }
      if(rtype==='mock'){ openSim(rk2); return; }
      startOpt(rk2);
      toast('已重新跑一遍 ATS 优化，记一条新记录');
      return;
    }

    var ppg = e.target.closest('#ptsPager [data-ppg]');
    if(ppg && !ppg.disabled){
      var tp = Math.max(1, Math.ceil(PLOG.length/PPL));
      var pv = ppg.dataset.ppg;
      if(pv==='prev') pLogPage = Math.max(1, pLogPage-1);
      else if(pv==='next') pLogPage = Math.min(tp, pLogPage+1);
      else pLogPage = Math.max(1, Math.min(tp, parseInt(pv,10)||1));
      renderPoints();
      return;
    }

    var cp = e.target.closest('[data-copy]');
    if(cp){ toast('修改建议已复制（示例页面）'); return; }

    var gats = e.target.closest('[data-goats]');
    if(gats){ goAtsFor(gats.dataset.goats); return; }
    if(e.target.closest('[data-gdclose]')){ closeGuard(); return; }
    if(e.target.closest('[data-delclose]')){ closeDel(); return; }
    if(e.target.closest('[data-delok]')){
      var dc = delCtx; closeDel();
      if(dc) doRemove(dc.type, dc.k, true);
      return;
    }
    if(e.target.closest('[data-gdraw]')){ guardStartRaw(); return; }
    var gdats = e.target.closest('[data-gdats]');
    if(gdats){ var gkk = gdK; closeGuard(); if(gkk) goAtsFor(gkk); return; }

    var ms = e.target.closest('[data-mockstart]');
    if(ms && offJobs.has(ms.dataset.k)){ toast('该岗位已下线，不能再开始模拟'); return; }
    if(ms){
      var mk3 = ms.dataset.k || runCtx.mock;
      if(useAts(mk3) && !atsVer(mk3)){ openGuard(mk3); return; }
      openSim(mk3); return;
    }

    if(e.target.closest('[data-simmic]')){ if(sim && sim.mic){ stopRec(); } else { startRec(); } return; }
    if(e.target.closest('[data-ssay]')){ if(sim) say(sim.qs[sim.i].q); return; }
    if(e.target.closest('[data-scam]')){ startCam(); return; }
    if(e.target.closest('[data-simnext]')){ simStep(1); return; }
    if(e.target.closest('[data-simprev]')){ simStep(-1); return; }
    if(e.target.closest('[data-repcopy]')){ toast('报告要点已复制（示例）'); return; }
    if(e.target.closest('[data-simclose]')){ closeSim(); return; }
    if(e.target.closest('[data-simexit]')){ closeSim(); toast('已退出模拟，未消耗积分'); return; }
    if(e.target.closest('[data-simagain]')){ var k2 = simLastK; closeSim(); if(k2) openSim(k2); return; }

    /* ---- 真实 AI 面试 ---- */
    var riStart = e.target.closest('[data-ristart]');
    if(riStart){ openRealInterview(riStart.dataset.k || runCtx.mock); return; }
    if(e.target.closest('[data-riclose]')){ closeRealInterview(); return; }
    if(e.target.closest('[data-riagain]')){
      var riK = ri && ri.k ? ri.k : null;
      closeRealInterview();
      if(riK) openRealInterview(riK);
      return;
    }
    if(e.target.closest('#riSend')){ sendRealAnswer(); return; }
    if(e.target.closest('[data-riend]')){ endRealInterview(); return; }

    var swl = e.target.closest('[data-sw]');
    if(swl){
      if(swl.id === 'swVisaOnly'){ setVisa(!S.visa); return; }
      swl.classList.toggle('on');
      if(swl.hasAttribute('aria-pressed')) swl.setAttribute('aria-pressed', swl.classList.contains('on') ? 'true' : 'false');
      if(swl.dataset.set){
        var cfg = lsGet(K_SET, null) || {digest:true, ats:true, sync:true};
        cfg[swl.dataset.set] = swl.classList.contains('on');
        lsSet(K_SET, cfg);
      }
      return;
    }

    var sortB = e.target.closest('#sortPop button[data-sort]');
    if(sortB){ S.sort = sortB.dataset.sort; $('#sortPop').classList.remove('on'); renderJobs(); return; }

    var optBtn = e.target.closest('#pop button[data-opt]');
    if(optBtn){
      S[popFor] = optBtn.dataset.opt || null;
      $('#pop').classList.remove('on');
      renderJobs(); return;
    }

    if(!e.target.closest('#pop')) $('#pop').classList.remove('on');
    if(!e.target.closest('#sortPop') && !e.target.closest('#sortBtn')) $('#sortPop').classList.remove('on');
  });

  $('#askClose').addEventListener('click', closeAsk);
  $('#askLater').addEventListener('click', onAskLater);
  $('#askNow').addEventListener('click', onAskNow);
  $('#askMask').addEventListener('click', function(e){ if(e.target===$('#askMask')) closeAsk(); });
  $('#gdMask').addEventListener('click', function(e){ if(e.target===$('#gdMask')) closeGuard(); });
  $('#delMask').addEventListener('click', function(e){ if(e.target===$('#delMask')) closeDel(); });
  $('#jobMask').addEventListener('click', function(e){ if(e.target===$('#jobMask')) closeJob(); });
  $('#svMask').addEventListener('click', function(e){ if(e.target===$('#svMask')) closeSv(); });
  $('#fmMask').addEventListener('click', function(e){ if(e.target===$('#fmMask')) closeFm(); });
  $('#dvMask').addEventListener('click', function(e){ if(e.target===$('#dvMask')) closeDirty(); });
  $('#riMask').addEventListener('click', function(e){ if(e.target===$('#riMask')) closeRealInterview(); });

  /* AI 选岗的「结果条数」下拉：只在匹配视图里，选择本身不触发请求 */
  document.addEventListener('change', function(e){
    var el = e.target;
    if(!el || el.id !== 'matchLimit') return;
    MATCH.filters = MATCH.filters || matchDefaultFilters();
    var n = Number(el.value);
    MATCH.filters.reportLimit = MATCH_LIMITS.indexOf(n) > -1 ? n : 8;
  });
  (function(){
    var box = $('#riText');
    if(box) box.addEventListener('keydown', function(e){
      if((e.ctrlKey || e.metaKey) && e.key === 'Enter'){ e.preventDefault(); sendRealAnswer(); }
    });
    document.addEventListener('keydown', function(e){
      if(e.key === 'Escape' && ri){ closeRealInterview(); }
    });
  })();

  function closeFloating(){
    var pop = $('#pop'), sp = $('#sortPop');
    if(pop && pop.classList.contains('on')) pop.classList.remove('on');
    if(sp && sp.classList.contains('on')) sp.classList.remove('on');
    popFor = null;
  }
  window.addEventListener('scroll', function(e){
    var t = e.target;
    if(t && t.nodeType===1 && t.closest && t.closest('#pop, #sortPop')) return;
    closeFloating();
  }, { passive:true, capture:true });
  window.addEventListener('resize', closeFloating);
  var frowEl = $('#frow');
  if(frowEl){ frowEl.addEventListener('scroll', closeFloating, { passive:true }); }

  document.addEventListener('keydown', function(e){
    if(e.key==='Escape'){
      if(jobCtx) closeJob();
      closeAsk(); $('#pop').classList.remove('on'); $('#sortPop').classList.remove('on'); if($('#fdrawer').classList.contains('on')) closeFilters(); if($('#clrMask').classList.contains('on')) closeClear();
    }
    if(e.key==='/' && !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)){
      var el = view==='ats'?'#atsQ':view==='mock'?'#mockQ':'#q';
      var target = $(el);
      if(target){ e.preventDefault(); go(view==='ats'||view==='mock'?view:'jobs'); setTimeout(function(){ target.focus(); },30); }
    }
  });

  /* 卡片键盘可达：Tab 到卡片上按 Enter / 空格打开详情（按钮自己处理自己的键） */
  document.addEventListener('keydown', function(e){
    if(e.key!=='Enter' && e.key!==' ' && e.key!=='Spacebar') return;
    var card = e.target && e.target.closest ? e.target.closest('.job[data-open]') : null;
    if(!card || e.target !== card) return;
    e.preventDefault();
    openJob(card.dataset.open, card);
  });

  /* 详情抽屉内的焦点循环：Tab 不跑到背景页面 */
  document.addEventListener('keydown', function(e){
    if(!jobCtx || e.key !== 'Tab') return;
    var list = jdFocusables();
    if(!list.length) return;
    var first = list[0], last = list[list.length-1];
    if(e.shiftKey && (document.activeElement === first || !$('#jobDlg').contains(document.activeElement))){
      e.preventDefault();
      last.focus();
    } else if(!e.shiftKey && document.activeElement === last){
      e.preventDefault();
      first.focus();
    }
  });

  function serverParams(){
    var regions = S.region.map(function(code){ return REGION_LABEL[code] || code; });
    var directions = S.fn.map(function(code){ return FN_DIRECTION[code]; }).filter(Boolean);
    return {
      search: S.q.trim(),
      regions: regions,
      directions: directions,
      sponsorship: S.visa ? 'yes' : ''
    };
  }
  function applyServerFilters(){
    if(!window.LXR || !LXR.filterJobs){ renderJobs(); return; }
    var seq = ++searchSeq;
    var rows = $('#rows');
    if(rows) rows.style.opacity = '0.45';
    LXR.filterJobs(serverParams()).then(function(result){
      if(seq !== searchSeq) return;
      JOBS = result.jobs;
      S.page = 1;
      if(rows) rows.style.opacity = '';
      renderJobs();
      if($('#fdrawer').classList.contains('on')) renderFilterBody();
    }).catch(function(){
      if(seq !== searchSeq) return;
      if(rows) rows.style.opacity = '';
      toast('筛选失败，请稍后重试');
    });
  }

  var qTimer = 0;
  $('#q').addEventListener('input', function(e){
    S.q = e.target.value;
    clearTimeout(qTimer);
    if(!window.LXR || !LXR.filterJobs){ renderJobs(); return; }
    qTimer = setTimeout(applyServerFilters, 350);
  });
  document.addEventListener('input', function(e){
    var el = e.target;
    if(!el || !el.classList || !el.classList.contains('frin')) return;
    syncRange(el.dataset.rng, el.closest('[data-frtrack]'));
  });
  /* 点轨道空白处：离得近的那个把手跳过去 */
  document.addEventListener('click', function(e){
    var box = e.target && e.target.closest ? e.target.closest('[data-frtrack]') : null;
    if(!box || (e.target.classList && e.target.classList.contains('frin'))) return;
    var a = box.querySelector('[data-part="lo"]'), b = box.querySelector('[data-part="hi"]');
    if(!a || !b) return;
    var r = box.getBoundingClientRect(); if(!r.width) return;
    var max = Number(a.max), step = Number(a.step) || 1;
    var v = Math.round(Math.min(1, Math.max(0, (e.clientX - r.left)/r.width)) * max / step) * step;
    var lo = Number(a.value), hi = Number(b.value);
    if(Math.abs(v - lo) <= Math.abs(v - hi)) a.value = v; else b.value = v;
    a.dispatchEvent(new Event('input', { bubbles: true }));
  });
  $('#atsQ').addEventListener('input', function(){ qPage.ats = {wait:1,done:1,off:1,all:1}; renderQueue('ats'); });
  $('#mockQ').addEventListener('input', function(){ qPage.mock = {wait:1,done:1,off:1,all:1}; renderQueue('mock'); });

  $('#resetAll').addEventListener('click', function(){
    clearFilters(false);
  });
  $('#emptyReset').addEventListener('click', function(){
    if(this.dataset.act==='q'){
      S.q=''; var qi=$('#q'); if(qi) qi.value='';
      S.page=1;
      applyServerFilters();
      return;
    }
    S.tab='all'; clearFilters(false);
  });

  $('#sortBtn').addEventListener('click', function(e){
    e.stopPropagation();
    $('#sortPop').classList.toggle('on');
    this.setAttribute('aria-expanded', $('#sortPop').classList.contains('on')?'true':'false');
  });

  var clrCtx = null;
  function openClear(type){
    clrCtx = type;
    var all = QUE[type];
    var offN = all.filter(function(x){ return offJobs.has(x.k); }).length;
    var liveArr = all.filter(function(x){ return !offJobs.has(x.k); });
    var doneN = liveArr.filter(function(x){ return x.s==='done'; }).length;
    var waitN = liveArr.length - doneN;
    $('#clrTitle').textContent = '清空'+(type==='ats'?' ATS 优化':' AI Mock ')+'列表？';
    $('#clrNote').innerHTML = all.length
      ? '队列内共 <b>'+all.length+'</b> 份记录（待'+(type==='ats'?'优化':'模拟')+' '+waitN+' 份、'+(type==='ats'?'已完成':'已模拟')+' '+doneN+' 份、已下线 '+offN+' 份），清空后会从队列、岗位状态和结果入口一起移除。'
      : '当前队列里没有记录。';
    $('#clrMask').classList.add('on');
  }
  function closeClear(){ clrCtx = null; $('#clrMask').classList.remove('on'); }
  function doClear(type){
    if(type==='ats'){
      QUE.ats = []; persist('ats');
      opt.clear(); lsSet(K_OPT, Array.from(opt));
      runCtx.ats = null;
      renderQueue('ats'); renderJobs();
      toast('已清空 ATS 列表，岗位恢复为「ATS 优化」');
    } else {
      var keys = QUE.mock.map(function(x){ return x.k; });
      QUE.mock = []; persist('mock');
      keys.forEach(function(k){ opt.delete(k); });
      lsSet(K_OPT, Array.from(opt));
      runCtx.mock = null;
      renderQueue('mock'); renderJobs();
      toast('已清空 AI Mock 列表，岗位恢复为「AI Mock」');
    }
  }

  $('#atsClear').addEventListener('click', function(){ openClear('ats'); });
  $('#mockClear').addEventListener('click', function(){ openClear('mock'); });
  $('#clrOk').addEventListener('click', function(){ var t = clrCtx; closeClear(); if(t) doClear(t); });
  $('#clrMask').addEventListener('click', function(e){ if(e.target === this) closeClear(); });
  $$('#clrMask [data-clrclose]').forEach(function(b){ b.addEventListener('click', closeClear); });

  $('#btnRefresh').addEventListener('click', function(){
    var svg = this.querySelector('svg');
    svg.style.transition='transform .55s'; svg.style.transform='rotate(360deg)';
    toast('正在刷新页面…');
    setTimeout(function(){ location.reload(); }, 480);
  });

  $('#btnReadAll').addEventListener('click', function(){
    var hasUnread = $$('.dotu[data-read]').length > 0;
    if(!hasUnread){ toast('暂无未读消息'); return; }
    readMsg = new Set([0,1]); lsSet(K_READ,Array.from(readMsg));
    $$('.dotu[data-read]').forEach(function(d){ d.classList.add('off'); });
    paintBadges(); toast('全部标为已读');
  });

  document.addEventListener('click', function(e){
    var rf = e.target.closest('#foldBar [data-rf]');
    if(rf){ resFilter = rf.dataset.rf; renderRes(); return; }
    if(e.target.closest('[data-fnew]')){ askFolderNew(); return; }
    if(e.target.closest('[data-fren]')){ askFolderRename(); return; }
    if(e.target.closest('[data-fdel]')){ askFolderDel(); return; }
    var pv = e.target.closest('[data-pv]');
    if(pv){ openPv(pv.dataset.pv); return; }
    if(e.target.closest('[data-pvclose]')){ closePv(); return; }
    if(e.target.closest('[data-pvhi]') && pvCtx){
      pvCtx.hi = !pvCtx.hi;
      var hb = $('#pvHi'); hb.classList.toggle('on', pvCtx.hi);
      var pit = resById(pvCtx.id);
      if(pit) $('#pvBody').innerHTML = pvPaperHTML(pit, pvCtx.hi);
      return;
    }
    if(e.target.closest('[data-pvuse]') && pvCtx){
      var it0 = resById(pvCtx.id); if(!it0) return;
      resCur = it0.id; lsSet(K_RES_CUR, resCur);
      $('#pvUse').style.display = 'none';
      renderRes();
      var ps = $('#pvSub'); if(ps && !ps.querySelector('.pvcur')) ps.insertAdjacentHTML('beforeend', '<span class="pvcur">ATS 使用中</span>');
      toast('ATS 会用「'+it0.name+'」');
      return;
    }
    var ruse = e.target.closest('[data-ruse]');
    if(ruse){ resCur = ruse.dataset.ruse; lsSet(K_RES_CUR, resCur); renderRes();
      var u = resById(resCur); toast('ATS 会用「'+(u?u.name:'')+'」'); return; }
    var rmv = e.target.closest('[data-rmove]');
    if(rmv){ askResMove(rmv.dataset.rmove); return; }
    var rrn = e.target.closest('[data-rren]');
    if(rrn){ askResRename(rrn.dataset.rren); return; }
    var rdl = e.target.closest('[data-rdel]');
    if(rdl){ askResDel(rdl.dataset.rdel); return; }
    var fpk = e.target.closest('[data-fpick]');
    if(fpk){ fmPick = fpk.dataset.fpick;
      $$('#fmBody .fmpick').forEach(function(b){ b.classList.toggle('on', b.dataset.fpick===fmPick); });
      return; }
    if(e.target.closest('[data-fmclose]')){ closeFm(); return; }
    if(e.target.closest('#fmOk')){
      if(!fmCfg) return;
      var val = $('#fmInput') ? $('#fmInput').value : '';
      fmCfg.onOk(val, fmPick);
      return;
    }
  });

  var dz = $('#dropZone');
  if(dz){
    dz.addEventListener('click', function(){ $('#upFile').click(); });
    ['dragenter','dragover'].forEach(function(ev){
      dz.addEventListener(ev, function(e){ e.preventDefault(); dz.classList.add('drop'); });
    });
    ['dragleave','dragend'].forEach(function(ev){
      dz.addEventListener(ev, function(e){ e.preventDefault(); dz.classList.remove('drop'); });
    });
    dz.addEventListener('drop', function(e){
      e.preventDefault(); dz.classList.remove('drop');
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if(f) upRun(f.name, f);
    });
  }
  $('#pvDl').addEventListener('click', function(){ toast('示例页面：导出 PDF 接口接入后可用'); });
  $('#pvMask').addEventListener('click', function(e){ if(e.target===this) closePv(); });
  $('#btnLogout').addEventListener('click', function(){ toast('示例页面：接入登录后即可退出'); });

  /* ==================================================== 侧栏收起 */
  var K_MINI='lrx_side_mini';
  function applyMini(on){
    document.body.classList.toggle('mini', on);
    var b = $('#sideToggle');
    if(!b) return;
    b.setAttribute('aria-expanded', on?'false':'true');
    b.setAttribute('aria-label', on?'展开侧边栏':'收起侧边栏');
  }
  $('#sideToggle').addEventListener('click', function(){
    var on = !document.body.classList.contains('mini');
    applyMini(on); lsSet(K_MINI,on);
  });
  /* 收起态下按 E 也能展开 */
  document.addEventListener('keydown', function(e){
    if(e.key==='Escape' && pvCtx){ closePv(); return; }
    if(e.key==='Escape' && document.body.classList.contains('mini')) applyMini(false);
  });
  applyMini(lsGet(K_MINI,false));

  /* ==================================================== 初始化 */
  /* 老数据里「已完成」但没有记录条目的，补一条，保证列表里有结果可看 */
  ['ats','mock'].forEach(function(ty){
    QUE[ty].forEach(function(it){
      it.h = it.h || [];
      if(it.s==='done' && !it.h.length){
        var r = makeRun(ty, it.k, 1); r.t = it.t || r.t; it.h = [r];
      }
    });
    lsSet(ty==='ats'?K_ATS:K_MOCK, QUE[ty]);
  });
  loadFilters();
  syncVisaUI();
  syncFilterMode();
  // 列表排序只用服务端能解释的口径（最新发布），匹配度在「AI 选岗」里看
  if(S.sort === 'match') S.sort = 'new';
  if((S.q.trim() || S.region.length || S.fn.length || S.visa) && window.LXR && LXR.filterJobs) applyServerFilters();
  else renderJobs();
  renderPoints();
  paintBadges();
  initMe();
  function initSet(){
    var cfg = lsGet(K_SET, null) || {digest:true, ats:true, sync:true};
    $$('[data-set]').forEach(function(sw){
      var on = cfg[sw.dataset.set] !== false;
      sw.classList.toggle('on', on);
      sw.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  initSet();
  if(readMsg.size) $$('.dotu[data-read]').forEach(function(d){ d.classList.add('off'); });
  var hv = location.hash.replace('#','');
  if(hv && $('#v-'+hv)) go(hv);
  /* 多开标签页时，别让某个旧标签把手里的旧队列写回去 */
  function syncStore(){
    QUE.ats = lsGet(K_ATS,[]); QUE.mock = lsGet(K_MOCK,[]);
    saved = new Set(lsGet(K_SAVED,[])); opt = new Set(lsGet(K_OPT,[]));
    offJobs = new Set(lsGet(K_OFF, []));
    resData = lsGet(K_RES, resData); resCur = lsGet(K_RES_CUR, resCur);
  }
  function syncAndPaint(){
    syncStore(); paintBadges(); renderJobs(); renderQueue('ats'); renderQueue('mock');
    if(typeof renderRes === 'function') renderRes();
  }
  /* 兜底轮询：file:// 多标签下 storage 事件不稳定，定时比对本地存储，变了就重绘 */
  var _syncStamp = '';
  function stampOf(){
    return [K_ATS,K_MOCK,K_SAVED,K_OPT,K_OFF,K_RES,K_RES_CUR].map(function(k){ return localStorage.getItem(k)||''; }).join('\u00a6');
  }
  setInterval(function(){
    var s = stampOf();
    if(s !== _syncStamp){ _syncStamp = s; syncAndPaint(); }
  }, 1500);
  _syncStamp = stampOf();
  window.addEventListener('storage', function(ev){
    if(!ev.key) return;
    if(ev.key!==K_ATS && ev.key!==K_MOCK && ev.key!==K_SAVED && ev.key!==K_OPT && ev.key!==K_OFF && ev.key!==K_RES && ev.key!==K_RES_CUR) return;
    syncAndPaint();
  });
  /* file:// 下部分浏览器不派发 storage 事件：切回页面 / 切换视图时主动对齐一次 */
  window.addEventListener('focus', syncAndPaint);
  document.addEventListener('visibilitychange', function(){ if(!document.hidden) syncAndPaint(); });
  var _dockT = 0;
  window.addEventListener('resize', function(){
    clearTimeout(_dockT);
    _dockT = setTimeout(function(){ syncFilterMode(); renderJobs(); }, 160);
  });
  /* 站内改 hash（站外链接、前进后退）也要切到对应视图 */
  window.addEventListener('hashchange', function(){
    var h = location.hash.replace('#','');
    syncStore();
    if(h && $('#v-'+h) && h!==view) go(h);
    paintBadges(); renderJobs(); renderQueue('ats'); renderQueue('mock');
  });
})();

;

/* ================= 浅色 / 深色主题切换 ================= */
(function(){
  var KEY='lrx_theme', root=document.documentElement, btn=document.getElementById('themeBtn');
  if(!btn) return;
  function label(t){
    var txt = t==='dark' ? '切换到浅色模式' : '切换到深色模式';
    btn.setAttribute('aria-label',txt); btn.title=txt;
  }
  function apply(t){
    t = (t==='dark') ? 'dark' : 'light';
    root.setAttribute('data-theme',t);
    label(t);
    try{ localStorage.setItem(KEY,t); }catch(e){}
  }
  label(root.getAttribute('data-theme')||'light');
  btn.addEventListener('click',function(){
    apply(root.getAttribute('data-theme')==='dark' ? 'light' : 'dark');
  });
})();
