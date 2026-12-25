-- Rollback 0206: remove U6-2 added tokens from public.job_country_taxonomy.
delete from public.job_country_taxonomy
where (token, kind) in (
  ('elancourt','city'),('élancourt','city'),('velizy-villacoublay','city'),('vélizy-villacoublay','city'),
  ('velizy','city'),('limours','city'),('gennevilliers','city'),('la ferte-saint-aubin','city'),
  ('la ferté-saint-aubin','city'),('neuilly-sur-seine','city'),('massy','city'),('cannes','city'),
  ('palaiseau','city'),('belfort','city'),('cholet','city'),('etrelles','city'),('meudon','city'),
  ('chatellerault','city'),('châtellerault','city'),('bois-colombes','city'),('bois colombes','city'),
  ('bois colombes cedex','city'),('getafe','city'),('boadilla del monte','city'),('albacete','city'),
  ('andoain','city'),('sant cugat del valles','city'),('sant cugat del vallès','city'),
  ('friedrichshafen','city'),('manching','city'),('immenstaad am bodensee','city'),('villach','city'),
  ('meyrin','city'),('hengelo','city'),('canary wharf','city'),('canary wharf 1 churchill place','city'),
  ('ampthill','city'),('abingdon','city'),('schenectady','city'),('niskayuna','city'),('waukesha','city'),
  ('appleton','city'),('santa claraca','city'),('sf office','city'),('remote any state','city'),
  ('one island east','city'),('woodlands','city'),('inflight catering centre 1','city'),('benalla','city'),
  ('samut prakan','city'),('asuncion','city'),('asunción','city'),('bukit jalil','city'),
  ('bukit jalil kl','city'),('haina','city'),
  ('gbr','alias'),('sgp','alias'),('fra','alias'),('deu','alias'),('nld','alias'),('esp','alias'),
  ('ita','alias'),('che','alias'),('swe','alias'),('pol','alias'),('irl','alias'),('aus','alias'),
  ('jpn','alias'),('kor','alias'),('twn','alias'),('hkg','alias'),('mys','alias'),('dom','alias'),
  ('pry','alias'),('phl','alias'),('idn','alias'),('tha','alias'),('bra','alias'),('mex','alias'),('chn','alias')
);
