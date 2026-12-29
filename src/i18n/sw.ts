/**
 * Kiswahili. Same keys as en.ts. Lines marked "// design" are the wording on the
 * design canvas; every other line was written by Claude and needs checking.
 */
import type { Dictionary } from "./en";

const sw: Dictionary = {
  common: {
    back: "Rudi", // design
    switchTo: "Switch to English", // design
    switchShort: "EN", // design
    retry: "Jaribu tena",
    yes: "Ndiyo", // design
    no: "Hapana", // design
    backHome: "Rudi mwanzo",
    orderFood: "Agiza chakula leo",
    change: "Badili", // design
    loading: "Inapakia…",
  },
  home: {
    setLocation: "Weka eneo", // design
    settings: "Mipangilio",
    sendTitle: "Tuma mzigo", // design
    sendKinds: "Nyaraka, nguo, manunuzi", // design
    sendSoon: "Tunaanza karibuni. Ona bei yako.", // design
    sendLive: "Ona bei kabla ya kutuma.",
    morning: "Habari za asubuhi.",
    afternoon: "Habari za mchana.", // design
    evening: "Habari za jioni.",
    lateNight: "Njaa ya usiku?",
    mood: "Ungependa kula nini?", // design
    breakfast: "Kifungua kinywa",
    lunch: "Mchana", // design
    dinner: "Usiku",
    drink: "Kinywaji", // design
    snack: "Vitafunwa", // design
    nearby: "Karibu nawe", // design
    now: "Sasa hivi", // design
    search: "Tafuta biryani, pizza, kahawa…", // design
    findFood: "Tafuta chakula",
    seeBreakfast: "Ona kifungua kinywa karibu nawe",
    seeLunch: "Ona chakula karibu nawe", // design
    seeDinner: "Ona chakula cha usiku karibu nawe",
    dropEyebrow: "Mwisho · Ijumaa 11:00",
    dropTitle: "Agiza Biryani ya Ijumaa", // design
    liveNow: "Ipo sasa",
    countdown: "siku {days}, masaa {hours}",
    recipes: "Mapishi", // design
    cook: "Pika mwenyewe leo usiku", // design
    daily: "Mapishi ya Kitanzania kila siku", // design
    footer: "Chakula chako kijacho kipo karibu.",
    sell: "Uza kwenye Sosika", // design
    ride: "Kuwa dereva wa Sosika", // design
    navHome: "Mwanzo", // design
    navSearch: "Tafuta", // design
    navOrders: "Oda", // design
    navCart: "Kikapu", // design
  },
  ride: {
    title: "Kuwa dereva wa Sosika", // design
    intro: "Pata kipato kwa kupeleka mizigo mjini kwako. Tutakupigia tutakapoanza huko.", // design
    name: "Jina kamili", // design
    phone: "Namba ya simu", // design
    town: "Mji wako", // design
    townExample: "Arusha, Moshi, Mwanza…", // design
    motorcycle: "Una pikipiki?", // design
    licence: "Una leseni?", // design
    keep: "Tunahifadhi taarifa hizi kwa miezi 12, au hadi uombe zifutwe.", // design
    send: "Tuma taarifa zangu", // design
    sending: "Inatuma…",
    chooseYesNo: "Chagua ndiyo au hapana.",
    closed: "Kwa sasa hatupokei maombi ya madereva.",
    doneTitle: "Tumepokea taarifa zako",
    doneBody: "Tutakupigia tutakapoanza {town}.",
  },
  send: {
    heading: "Tunapeleka nini?", // design
    item: "Mzigo", // design
    from: "Chukua kutoka", // design
    to: "Mzigo unaenda wapi?",
    choose: "Chagua",
    note: "Utaona bei kabla ya kutuma. Huhitaji akaunti.", // design
    notLive: "Huduma bado haijaanza. Hakuna dereva atakayekuja.",
    orderInstead: "Agiza chakula", // design
    continue: "Ona bei",
    closed: "Kutuma mizigo bado hakujaanza.",
    notChosen: "Bado hujachagua",
  },
  items: {
    documents: "Nyaraka", // design
    clothing: "Nguo", // design
    parcel: "Manunuzi", // design
    electronics: "Elektroniki", // design
    food: "Chakula",
    other: "Kingine", // design
  },
  places: {
    pickupTitle: "Tuchukue wapi?", // design
    dropoffTitle: "Mzigo unaenda wapi?",
    here: "Nilipo sasa hivi", // design
    searchPickup: "Au tafuta mahali", // design
    searchDropoff: "Mahali, mtaa au alama", // design
    searchExample: "Mfano: Njiro Complex",
    map: "Weka kwenye ramani", // design
    recent: "Maeneo ya karibuni", // design
    why: "Tunatumia eneo lako kwa bei na usafirishaji wa mzigo huu tu.", // design
    myLocation: "Eneo langu",
    pinned: "Eneo ulilochagua",
    fromReceiver: "Eneo kutoka kwa mpokeaji",
    locating: "Tunakutafuta…",
    denied: "Hatuwezi kuona eneo lako. Tafuta mahali au tumia ramani.",
    locationFailed: "Hatukuweza kukupata. Jaribu tena, tafuta, au tumia ramani.",
    searching: "Inatafuta…",
    noResults: "Hakuna mahali palipopatikana. Jaribu jina lingine, au tumia ramani.",
    searchFailed: "Utafutaji haufanyi kazi. Tumia ramani au eneo ulipo.",
    mapFailed: "Ramani haikufunguka. Tafuta mahali au tumia eneo ulipo.",
    mapTitle: "Sogeza ramani hadi mahali penyewe",
    landmarkLabel: "Dereva ataona nini hapo?",
    landmarkExample: "Geti la bluu, karibu na duka la dawa",
    pickHere: "Chukua hapa",
    bringHere: "Lete hapa",
    zoomIn: "Kuza zaidi ili uweke mahali kamili.",
  },
  link: {
    askTitle: "Huna uhakika? Muulize mpokeaji",
    askHelp: "Mtumie kiungo kwa WhatsApp. Ataweka mahali kamili.",
    yourName: "Jina lako la kwanza",
    create: "Tengeneza kiungo",
    share: "Tuma kwa WhatsApp",
    copy: "Nakili kiungo",
    copied: "Imenakiliwa",
    waiting: "Tunamsubiri mpokeaji…",
    waitingHelp: "Acha ukurasa huu wazi, au urudi baadaye. Kiungo kinafanya kazi kwa saa 1.",
    answered: "Mpokeaji ameweka mahali.",
    newLink: "Tengeneza kiungo kipya",
    message: "{name} anataka kukutumia mzigo kupitia Sosika. Onyesha unakopaswa kwenda: {url}",
    title: "{name} anakutumia mzigo",
    body: "{item}. Onyesha unakopaswa kwenda.",
    useHere: "Tumia eneo nilipo sasa",
    added: "Eneo limeongezwa",
    elsewhere: "Nitakuwa mahali pengine",
    privacy: "Eneo lako litatumika kwa mzigo huu tu. Huhitaji programu wala akaunti.",
    confirm: "Thibitisha mahali pa kupokea",
    thanks: "Asante. {name} amepata mahali ulipo.",
    notLive: "Huduma bado haijaanza, kwa hiyo hakuna dereva anayekuja.",
  },
  details: {
    title: "Mzigo uko karibu kuondoka",
    titleInterest: "Bei yako",
    size: "Mzigo ni mkubwa kiasi gani?",
    small: "Mdogo",
    smallHint: "Unaingia kwenye begi",
    medium: "Wa wastani",
    mediumHint: "Unaingia kwenye boksi la dereva",
    pickupLandmark: "Alama ya pa kuchukulia",
    dropoffLandmark: "Alama ya pa kupeleka",
    yourPhone: "Namba yako ya simu", // design
    theirPhone: "Namba ya mpokeaji",
    payer: "Nani analipa dereva?",
    iPay: "Nalipa mimi",
    theyPay: "Analipa mpokeaji",
    payAtPickup: "Utalipa mzigo unapochukuliwa",
    payAtDropoff: "Atalipa mzigo unapofika",
    worth: "Mzigo una thamani gani?",
    worthExample: "TZS, hadi {max}",
    gettingPrice: "Tunatafuta bei yako…",
    priceFailed: "Hatukuweza kupata bei.",
    tripTooLong: "Safari hii ni ndefu kuliko tunavyobeba. Chagua maeneo yaliyo karibu zaidi.",
    differentTowns: "Pa kuchukulia na pa kupeleka ni miji tofauti. Tunapeleka ndani ya mji mmoja.",
    priceRefreshed: "Bei imesasishwa. Ikague kisha bonyeza tena.",
    distance: "Takriban km {km}",
    banned: "Ukituma, unathibitisha haumo kwenye vitu vilivyokatazwa: pesa taslimu, silaha, dawa za kulevya, pombe, wanyama hai, au kitu chochote hatari au haramu.",
    bannedInterest: "Ukihifadhi, unathibitisha haumo kwenye vitu vilivyokatazwa: pesa taslimu, silaha, dawa za kulevya, pombe, wanyama hai, au kitu chochote hatari au haramu.",
    save: "Hifadhi ombi langu",
    send: "Tuma",
    saving: "Inahifadhi…",
    keep: "Tunahifadhi ombi lako kwa miezi 12.",
  },
  saved: {
    soonTitle: "Tunaanza karibuni",
    noRider: "Hakuna dereva anayekuja kuchukua mzigo huu.",
    body: "Tumehifadhi ombi lako. Tutakutumia SMS moja tutakapoanza kupeleka mizigo {town}.",
    sentTitle: "Ombi limetumwa",
    sentBody: "Namba ya ombi lako ni {code}.",
    itemLine: "{item}, {size}",
    priceLater: "TZS {fee} tutakapoanza",
  },
  notOpen: {
    title: "Bado hatujafika {town}", // design
    titleUnknown: "Bado hatujafika huko",
    body: "Acha namba yako. Tutakutumia SMS moja tutakapoanza kupeleka mizigo huko.", // design
    phone: "Namba yako ya simu", // design
    cta: "Nijulisheni mkianza", // design
    keep: "Hakuna dereva atakayekuja leo. Tutatumia namba yako kwa hili tu, na kuihifadhi kwa miezi 12.",
    riderTitle: "Una pikipiki?", // design
    riderBody: "Tunafungua mji ukiwa na madereva. Jiunge ili tuanze {town} mapema.", // design
    riderBodyUnknown: "Tunafungua mji ukiwa na madereva. Jiunge ili tuanze kwako mapema.",
    doneTitle: "Tumehifadhi namba yako",
    doneBody: "Tutakutumia SMS moja tutakapoanza kupeleka mizigo {town}.",
    doneBodyUnknown: "Tutakutumia SMS moja tutakapoanza kupeleka mizigo huko.",
  },
  errors: {
    "delivery-closed": "Kutuma mizigo bado hakujaanza.",
    "rider-form-closed": "Kwa sasa hatupokei maombi ya madereva.",
    "missing-field": "Kuna kitu hakijajazwa.",
    "invalid-field": "Kuna kitu hakijajazwa sawasawa.",
    "location-missing": "Chagua mahali kwenye ramani.",
    "location-outside-tanzania": "Mahali hapo hapako Tanzania.",
    "phone-invalid": "Weka namba ya simu ya Tanzania, mfano 0712 345 678.",
    "name-missing": "Weka jina lako.",
    "town-missing": "Weka mji wako.",
    "value-invalid": "Weka thamani kwa shilingi kamili.",
    "value-too-high": "Thamani ya mzigo huu ni kubwa kuliko tunavyoweza kubeba.",
    "banned-items-not-confirmed": "Tafadhali thibitisha mzigo haumo kwenye vitu vilivyokatazwa.",
    "quote-only-fields": "Kuna hitilafu kwenye bei. Pata bei mpya.",
    "quote-not-found": "Bei hiyo haipo tena. Pata bei mpya.",
    "quote-used": "Bei hiyo imeshatumika. Pata bei mpya.",
    "quote-expired": "Muda wa bei hiyo umekwisha. Pata bei mpya.",
    "town-closed": "Kwa sasa hatupokei maombi katika mji huu.",
    "daily-limit": "Umefika kikomo cha leo. Jaribu tena kesho.",
    "bot-check-required": "Tafadhali kamilisha uhakiki wa usalama.",
    "bot-check-failed": "Uhakiki wa usalama haukufaulu. Jaribu tena.",
    "not-configured": "Huduma hii haipatikani kwa sasa.",
    "sign-in-required": "Kutuma kunahitaji kuingia kwa namba ya simu, jambo ambalo bado halipatikani.",
    "sign-in-expired": "Muda wako wa kuingia umekwisha. Ingia tena.",
    "phone-mismatch": "Ingia kwa namba ile ile unayoweka kama mtumaji.",
    impersonating: "Huwezi kufanya hivyo ukiwa umeingia kama mtu mwingine.",
    "link-not-found": "Kiungo hiki hakifanyi kazi.",
    "link-expired": "Muda wa kiungo umekwisha. Muombe mtumaji kiungo kipya.",
    "link-used": "Kiungo hiki kimeshatumika.",
    "resource-exhausted": "Umejaribu mara nyingi mno. Subiri dakika moja kisha jaribu tena.",
    internal: "Kuna hitilafu upande wetu. Jaribu tena.",
    offline: "Huna mtandao. Angalia muunganisho kisha jaribu tena.",
    network: "Hatukuweza kuifikia Sosika. Jaribu tena.",
    unknown: "Kuna hitilafu. Jaribu tena.",
  },
};

export default sw;
