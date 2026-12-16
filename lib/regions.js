// Regions measured by the latency test. All are Oracle Cloud Infrastructure (OCI) commercial
// regions. The probe target is each region's public Object Storage endpoint, which answers
// unauthenticated GET / with a small 404 JSON body, allows CORS from any origin, and returns an
// opc-request-id header whose prefix identifies the serving datacenter (all verified 2026-12-11).
//
// selected: true  = in the selected set of regions shown first
// selected: false = other OCI commercial regions, shown for comparison
// code = expected opc-request-id prefix (OCI region key, lowercase).
// lat/lon = approximate coordinates of the region's metro area (Oracle does not publish exact
//           datacenter locations); used only for distance and theoretical-minimum latency.
// Excluded: eu-jovanovac-1 (Serbia) - its endpoint did not resolve at objectstorage.<region>.oraclecloud.com.
// Kept outside functions/ so it is bundled as a module, not exposed as a route.

const SELECTED = [
  ['us-ashburn-1',      'Ashburn, VA, US',       'iad',   39.04,   -77.49],
  ['us-chicago-1',      'Chicago, IL, US',       'ord',   41.88,   -87.63],
  ['us-phoenix-1',      'Phoenix, AZ, US',       'phx',   33.45,  -112.07],
  ['us-sanjose-1',      'San Jose, CA, US',      'sjc',   37.34,  -121.89],
  ['ca-toronto-1',      'Toronto, CA',           'yyz',   43.65,   -79.38],
  ['ca-montreal-1',     'Montreal, CA',          'yul',   45.50,   -73.57],
  ['mx-queretaro-1',    'Queretaro, MX',         'qro',   20.59,  -100.39],
  ['mx-monterrey-1',    'Monterrey, MX',         'mty',   25.69,  -100.32],
  ['sa-saopaulo-1',     'Sao Paulo, BR',         'gru',  -23.55,   -46.63],
  ['uk-london-1',       'London, UK',            'lhr',   51.51,    -0.13],
  ['uk-cardiff-1',      'Newport, UK',           'cwl',   51.58,    -3.00],
  ['eu-amsterdam-1',    'Amsterdam, NL',         'ams',   52.37,     4.90],
  ['eu-frankfurt-1',    'Frankfurt, DE',         'fra',   50.11,     8.68],
  ['eu-zurich-1',       'Zurich, CH',            'zrh',   47.38,     8.54],
  ['af-johannesburg-1', 'Johannesburg, ZA',      'jnb',  -26.20,    28.05],
  ['ap-mumbai-1',       'Mumbai, IN',            'bom',   19.08,    72.88],
  ['ap-singapore-1',    'Singapore, SG',         'sin',    1.35,   103.82],
  ['ap-sydney-1',       'Sydney, AU',            'syd',  -33.87,   151.21],
];

const OTHER_REGIONS = [
  // Americas
  ['sa-vinhedo-1',      'Vinhedo, BR',           'vcp',  -23.03,   -46.98],
  ['sa-santiago-1',     'Santiago, CL',          'scl',  -33.45,   -70.67],
  ['sa-valparaiso-1',   'Valparaiso, CL',        'vap',  -33.05,   -71.62],
  ['sa-bogota-1',       'Bogota, CO',            'bog',    4.71,   -74.07],
  // Europe
  ['eu-paris-1',        'Paris, FR',             'cdg',   48.86,     2.35],
  ['eu-marseille-1',    'Marseille, FR',         'mrs',   43.30,     5.37],
  ['eu-milan-1',        'Milan, IT',             'lin',   45.46,     9.19],
  ['eu-turin-1',        'Turin, IT',             'nrq',   45.07,     7.69],
  ['eu-madrid-1',       'Madrid, ES',            'mad',   40.42,    -3.70],
  ['eu-madrid-3',       'Madrid (3), ES',        'orf',   40.42,    -3.70],
  ['eu-stockholm-1',    'Stockholm, SE',         'arn',   59.33,    18.07],
  // Middle East and Africa
  ['il-jerusalem-1',    'Jerusalem, IL',         'mtz',   31.77,    35.21],
  ['me-riyadh-1',       'Riyadh, SA',            'ruh',   24.71,    46.68],
  ['me-jeddah-1',       'Jeddah, SA',            'jed',   21.49,    39.19],
  ['me-abudhabi-1',     'Abu Dhabi, AE',         'auh',   24.45,    54.38],
  ['me-dubai-1',        'Dubai, AE',             'dxb',   25.20,    55.27],
  ['af-casablanca-1',   'Casablanca, MA',        'lej',   33.57,    -7.59],
  // Asia Pacific
  ['ap-melbourne-1',    'Melbourne, AU',         'mel',  -37.81,   144.96],
  ['ap-hyderabad-1',    'Hyderabad, IN',         'hyd',   17.39,    78.49],
  ['ap-batam-1',        'Batam, ID',             'hsg',    1.05,   104.03],
  ['ap-singapore-2',    'Singapore West, SG',    'xsp',    1.35,   103.82],
  ['ap-kulai-2',        'Kulai, MY',             'jbp',    1.66,   103.60],
  ['ap-tokyo-1',        'Tokyo, JP',             'nrt',   35.68,   139.69],
  ['ap-osaka-1',        'Osaka, JP',             'kix',   34.69,   135.50],
  ['ap-seoul-1',        'Seoul, KR',             'icn',   37.57,   126.98],
  ['ap-chuncheon-1',    'Chuncheon, KR',         'yny',   37.88,   127.73],
];

// Geographic grouping for the region picker, derived from the OCI region identifier prefix.
function areaOf(region) {
  if (/^(us|ca|mx)-/.test(region)) return 'North America';
  if (/^sa-/.test(region)) return 'South America';
  if (/^(eu|uk)-/.test(region)) return 'Europe';
  if (/^(me|il|af)-/.test(region)) return 'Middle East & Africa';
  return 'Asia Pacific';
}

const build = (list, selected) =>
  list.map(([region, location, code, lat, lon]) => ({
    region,
    location,
    code,
    lat,
    lon,
    selected,
    area: areaOf(region),
    url: `https://objectstorage.${region}.oraclecloud.com/`,
  }));

export const REGIONS = [...build(SELECTED, true), ...build(OTHER_REGIONS, false)];
