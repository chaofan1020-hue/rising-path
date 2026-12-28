-- Rollback for 0210_u8_1_country_taxonomy_and_guards.sql

delete from public.job_country_taxonomy
where kind = 'city'
  and token in (
    'rio rancho', 'langhorne', 'roseville', 'palmetto', 'yucaipa', 'el dorado hills',
    'valley view', 'remote (any state)', 'remote nationwide', 'fort erie', 'greenock',
    'mnchen', 'nordenham', 'wunstorf', 'thonon', 'thonon-les-bains', 'pont-audemer',
    'buc', 'villeneuve d ascq', 'villeneuve-d''ascq', 'balma', 'champigny-sur-marne',
    'montigny-le-bretonneux', 'la garenne-colombes', 'vitry-sur-seine', 'zaventem',
    'hasselt', 'zamudio', 'zipf', 'airfreight terminal 5',
    'pingxiang', 'nanchang', 'zunyi', 'quzhou', 'shaoguan', 'pingdingshan', 'yancheng',
    'wenzhou', 'ilheus', 'ilhéus', 'cajamar', 'zacualtipan', 'zapopan',
    'ciudad del carmen', 'campeche', 'tabasco', 'cunduacan', 'cunduacán', 'tanauan',
    'nongsa', 'senai', 'al-khobar'
  );
