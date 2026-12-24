// 猜測原文是哪一種語言，給本地模型用：告訴它語言才翻得準，也才能略過它翻不好的語言。
// 雲端服務會自己判定，不需要這裡的結果。

// 只收能分辨語言的常見字；和英文同形的字（例：西班牙文的 me、德文的 die）不收
const WORDS = {
  en: 'the is are am was were be been being you your youre u ur i im ive he hes she his her him it its we they them their my mine this that thats these those there theres here to of and or but for from with without about what whats when where who why how which not dont doesnt didnt cant wont isnt aint do does did done have has had having can could will would should gonna wanna gotta just really very too so if then than because all any some more most again still never always now today tomorrow yesterday tonight get got go going come coming see saw look looks like love good great nice best better bad worst first last new old one two time day game play playing played stream streamer chat bro dude guys man lol lmao omg wtf ngl tbh pls please thanks thank hello hi hey bye welcome please let lets make makes made know think need want say said yes yeah yep nope by on in at up down out off over into only even much many way back me neither same real save main fr cap a no son of',
  es: 'de la en no me se y a el los las una unos unas del al es son está estás estoy están soy eres somos fue era hay que qué quien quién cómo como cuándo cuando dónde donde por para pero porque sin con muy más también tambien ya aquí aqui ahora hoy mañana ayer siempre nunca todo todos nada algo mi mis tu tus su te lo le nos hola gracias buenas buenos noches tardes amigo juego jugar juegas juega jugando puedes puede puedo quiero quieres tienes tiene tengo vas voy va vamos eso esto esta este esa ese jajaja jaja jajaj genial encanta mejor peor casi vez hermano jefe directo saludos desde bien mal hacer haces hace muerto mueres nivel pantalla sonido cuidado risa muero suerte navidad feliz equipo ánimo',
  fr: 'de la en à a le les une des du est sont suis êtes sommes était que qui quoi où quand comment pourquoi combien avec sans pour dans sur mais donc très plus aussi déjà ici maintenant demain hier toujours jamais tout tous rien je tu il elle nous vous ils moi toi mon ma mes ton ta tes ses notre votre leur ce cette ces ça cela ne pas bonjour bonsoir salut merci mdr ptdr jeu jouer joues joue jouez peux peut veux veut fait fais faire vas vais encore trop bien c’est c\'est j’ai j\'ai t’es t\'es qu’est l’ d’ depuis temps au aux et ou meilleur niveau écran attention courage va mort mourir arriver rire allez quel quelle chance noël croit nul',
  de: 'in so da am an im der das den dem des ein eine einen einem einer ist sind bin bist wart sein ich du er wir ihr mich mir dich dir uns euch mein meine dein deine und oder aber weil wenn dass nicht kein keine was wie wo wann warum wer welche welcher welches mit ohne für auf aus bei nach von zu zum zur über unter hinter vor sehr mehr auch schon noch nur jetzt heute morgen gestern immer nie alles nichts etwas hallo danke bitte guten abend tag spiel spielen spielst spielt kannst kann willst will haben hast habe hat geht gehst machen machst macht gut besser schön ja nein doch mal eigentlich echt wirklich krass benutzt pass bis vorsicht lache lachen stark knapp viel glück lieber nimm weihnachten mal',
  pt: 'de a o e me se que da do os uma uns umas dos das na nas nos em é são está estou estão sou foi era não sim que quem como quando onde por para pra mas porque sem com muito muita mais também já aqui agora hoje amanhã ontem sempre nunca tudo todos nada algo eu você vocês voce vc ele ela eles meu minha seu sua olá oi obrigado obrigada valeu boa bom noite tarde dia jogo jogar joga jogando pode posso quero quer tem tenho vai vou vamos isso isto essa esse esta kkk kkkk kkkkk kkkkkk rsrs cara mano melhor pior quase vez cheguei perdi live fala salve cuidado jogada linda lindo morri rir galera sorte feliz natal pessoal primeira aqui adorei hein certo música vai',
  it: 'la le a e si mi ti il lo gli una uno di del della dei delle degli è sono sei siamo era che chi cosa come quando dove perché perche con senza per ma molto più anche già qui adesso ora oggi domani ieri sempre mai tutto tutti niente io tu lui lei noi voi mio mia tuo tua suo sua questo questa quello quella non sì ciao grazie buonasera buongiorno gioco giocare giochi gioca puoi può posso voglio vuoi hai ho ha fai fa vai vado bene male bella bello bravo bravissimo prima volta ahahah ahah davvero proprio forte livello quanto attento dietro bella ridere morto troppo basso canzone puoi usa spada',
  vi: 'là có không được này gì vậy anh chị em ơi quá hay cho với chơi hát bài nào rồi đi nhé vui mọi người',
  id: 'yang dan di ke dari ini itu untuk dengan tidak nggak gak ga enggak bukan sudah udah belum akan bisa ada apa siapa kapan dimana kenapa mengapa bagaimana gimana aku saya kamu kau lu gue gua dia kita kami mereka banget sekali juga lagi aja saja dong sih deh nih tuh kok ya yah bang abang kak kakak mas om semangat terus halo selamat pagi siang malam terima kasih makasih mantap keren bagus jelek lucu wkwk wkwkwk wkwkwkwk mainnya mati menang kalah orang hari besok kemarin sekarang nanti streamingnya gamenya nya baru pertama nonton jangan awas besok jam berapa kiri kanan jago ketawa game',
  nl: 'het een van zijn ik jij je hij zij wij jullie niet geen maar ook wel nog naar voor met zonder waarom wanneer hoe wat wie waar deze dit dat heb hebt heeft bent ben goed leuk mooi spel spelen speelt dankjewel hallo vandaag morgen gisteren altijd nooit goedenavond allemaal lekker',
  tl: 'ang mga ng sa na ay ako ikaw siya kami tayo sila ko mo niya naman lang po opo hindi oo ano sino kailan saan bakit paano galing salamat magandang gabi umaga idol lodi kuya ate ba yung kasi grabe',
  tr: 'bir ve bu şu için ile değil çok daha ama nasıl neden nerede kim ne zaman ben sen biz siz onlar var yok evet hayır merhaba selam teşekkürler oyun oynuyorsun güzel iyi abi hocam',
  pl: 'nie tak jest są się na do ze co jak kiedy gdzie dlaczego kto ale czy bardzo już jeszcze tylko dzisiaj jutro wczoraj cześć dzięki dziękuję gra grać grasz dobry dobra super witam mam masz jestem jesteś',
};
const LISTS = Object.entries(WORDS).map(([language, words]) => [language, new Set(words.split(' '))]);

// 只有某些語言才用的字母
const LETTERS = [
  ['vi', /[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/iu],
  ['es', /[ñ¿¡]/iu],
  ['pt', /[ãõ]/iu],
  ['de', /ß/u],
  ['fr', /[œûîë]|(?<!\p{L})[cjmnstq]['’](?=\p{L}{2})/iu],
  ['tr', /[ğşı]/u],
  ['pl', /[łąęśźżćń]/iu],
];
const ACCENTED = /[\u00C0-\u024F\u1E00-\u1EFF]/u;

const SCRIPTS = [
  ['ko', /\p{Script=Hangul}/u],
  ['th', /\p{Script=Thai}/u],
  ['uk', /[іїєґ]/iu],
  ['ru', /\p{Script=Cyrillic}/u],
  ['fa', /[پچژگ]/u],
  ['ar', /\p{Script=Arabic}/u],
  ['el', /\p{Script=Greek}/u],
  ['he', /\p{Script=Hebrew}/u],
  ['hi', /\p{Script=Devanagari}/u],
];

function identifyLatin(text) {
  const lower = text.toLowerCase().replaceAll('’', "'");
  const tokens = lower.match(/\p{L}[\p{L}\p{M}']*/gu) ?? [];
  const scores = LISTS.map(([language, words]) => [
    language,
    tokens.filter((token) => words.has(token) || (language === 'en' && words.has(token.replaceAll("'", '')))).length,
  ]);
  for (const [language, pattern] of LETTERS) {
    if (!pattern.test(lower)) continue;
    const entry = scores.find(([name]) => name === language);
    if (entry) entry[1] += 2;
    else scores.push([language, 2]);
  }
  scores.sort((a, b) => b[1] - a[1]);
  const [[best, top], [, second]] = scores;
  // 完全沒有線索：有重音符號就不是英文；沒有的話多半是英文的短句或遊戲用語
  if (top === 0) return ACCENTED.test(lower) ? null : 'en';
  if (top > second) return best;
  // 平手時，有英文就當英文，否則看不出來
  return scores.some(([language, score]) => language === 'en' && score === top) && !ACCENTED.test(lower) ? 'en' : null;
}

// language：filter.js 的初步判斷（'en'、'ja' 或 'other'）。看不出是哪一種語言時回傳 null
export function identifyLanguage(text, language) {
  if (language === 'ja') return 'ja';
  for (const [name, pattern] of language === 'other' ? SCRIPTS : []) if (pattern.test(text)) return name;
  return /\p{Script=Latin}/u.test(text) ? identifyLatin(text) : null;
}
