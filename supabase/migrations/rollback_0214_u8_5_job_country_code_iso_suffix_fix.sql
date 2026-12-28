-- Rollback 0214: restore `wa,us` priority and remove added U8-5 city tokens.
-- (To restore the pre-0214 `job_country_code` body, replay 0190 / pre-0214 snapshot.)

update public.job_country_taxonomy
   set priority = 5
 where token = 'wa,us' and kind = 'state' and country_code = 'US';

delete from public.job_country_taxonomy
 where kind = 'alias' and token = 'gbr' and country_code = 'GB';

delete from public.job_country_taxonomy
 where kind = 'city'
   and token in (
     'oberhausen', 'heppenheim', 'heppenheim (bergstraße)', 'paderborn',
     'grafenau', 'wolkenstein', 'erzgebirge', 'heilbronn', 'burscheid',
     'schwabach', 'andernach', 'schwerin', 'hanau', 'ehningen',
     'heidenheim an der brenz', 'luedinghausen', 'lüdinghausen', 'poppendorf',
     'freiburg im breisgau', 'altenkirchen', 'lübeck', 'lubeck', 'erding',
     'vianen', 'rijswijk', 'amstelveen', 'nunspeet', 'geleen', 'apeldoorn',
     'rosmalen', 'terneuzen', 'capelle aan den ijssel',
     'ste-julie', 'sainte-julie', 'boucherville', 'chateauguay', 'châteauguay',
     'cowansville', 'brockville', 'red deer', 'hagersville', 'carseland',
     'moberly lake', 'capitale nationale', 'capitale-nationale', 'monteregie',
     'montérégie', 'estrie', 'thetford', 'fawley', 'tutbury', 'dalston',
     'la seyne sur mer', 'la seyne-sur-mer',
     'fremantle', 'bunbury', 'kalgoorlie', 'west perth'
   );
