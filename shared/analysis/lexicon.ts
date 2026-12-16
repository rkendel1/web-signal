/**
 * The phrase rules. Each has a stable id (corrections refer to it), a human label, the dimension it informs, and a
 * weight. `covers` means the matched text carries no content of its own: it is removed before measuring what is left.
 *
 * These are signals, not proof. "Great question!" is a formula whoever typed it; a comment that says it and then
 * explains something is judged on the explanation.
 */
import type { Dimension } from "./types.ts";

export interface PhraseRule {
  id: string;
  label: string;
  dimension: Dimension;
  weight: number;
  pattern: RegExp;
  covers?: boolean;
}

const r = (id: string, dimension: Dimension, weight: number, label: string, pattern: RegExp, covers = false): PhraseRule => ({ id, dimension, weight, label, pattern, covers });

const PRAISE_ADJ = "great|nice|awesome|amazing|amasing|awsome|fantastic|cool|good|excellent|wonderful|fantastic|beautiful|brilliant|lovely|incredible|epic|solid|helpful|informative|interesting|insightful|valuable|useful";
const PRAISE_NOUN = "video|vid|content|post|song|track|question|stuff|job|work|explanations?|learning|visuals?|animations?|production|editing|presentation|tutorial|advice|insights?|share|one|read|tips?|info|information|points?|breakdown|build|recipe";

/** Generic responses: words that could be posted under anything. */
export const GENERIC: PhraseRule[] = [
  r("generic.praise", "originality", 0.5, "Generic praise", new RegExp(`\\b(?:(?:very|really|so|such an?|super|truly)\\s+)?(?:${PRAISE_ADJ})\\s+(?:${PRAISE_NOUN})\\b(?:\\s+(?:bro|man|dude|guys|as always|!+))?`, "gi"), true),
  r("generic.praise", "originality", 0.5, "Generic praise", new RegExp(`\\b(?:${PRAISE_NOUN})\\s+(?:is|was)\\s+(?:so\\s+)?(?:${PRAISE_ADJ})\\b`, "gi"), true),
  r("generic.praise", "originality", 0.5, "Generic praise", /\b(?:i\s+)?(?:absolutely\s+|really\s+|just\s+)?lov(?:e|ed|ing)\s+(?:(?:this|your|the|that)\s+(?:song|video|vid|channel|content|track|album|recipe|build|series|music|voice|editing|work|explanation|stuff|one|part|guy)s?|this|it|your\s+work)\b(?:\s+so\s+much)?/gi, true),
  r("generic.praise", "originality", 0.5, "Generic praise", /\b(?:so|very|super)\s+(?:cool|good|nice|helpful|true|useful|awesome|amazing)\b|\bwow\b|\blooks?\s+(?:so\s+)?(?:delicious|good|amazing|great|tasty|yummy)\b|\bvery\s+(?:valuable|informative)\b/gi, true),
  r("generic.praise", "originality", 0.5, "Generic praise", /\b(?:keep\s+(?:it\s+up|up\s+the\s+(?:great|good|amazing)\s+work)|as\s+always|you\s+(?:never\s+)?(?:nailed|killed)\s+it|well\s+done|great\s+job|good\s+job|banger|masterpiece)\b/gi, true),
  r("generic.thanks", "originality", 0.4, "Generic thanks", /\b(?:thanks?|thank\s+you)(?:\s+so\s+much)?(?:\s+for\s+(?:sharing|posting|this|the\s+(?:video|post|info|tips?|advice)))?\b/gi, true),
  r("generic.agreement", "originality", 0.6, "Empty agreement", /^\s*(?:this|same|so\s+true|true|exactly|following|\+1|agreed|bump|facts|real|underrated)\s*[.!]*\s*$/gi, true),
  r("generic.agreement", "originality", 0.6, "Empty agreement", /\b(?:me\s+too|same\s+(?:here|problem|issue|question|thing|for\s+me)(?:\s+here)?|following(?:\s+(?:for|this|along))?(?:\s+(?:answers|updates|replies))?|(?:i'?ve\s+)?(?:been\s+)?(?:wondering|asking\s+myself|thinking)\s+(?:about\s+)?(?:this|that|the\s+same(?:\s+thing)?)(?:\s+too)?|i\s+(?:had|have)\s+the\s+same\s+question|good\s+question)\b/gi, true),
  r("generic.agreement", "originality", 0.6, "Empty agreement", /\b(?:couldn'?t\s+agree\s+more|i\s+(?:totally|completely|100%)\s+agree|(?:so|very)\s+true|this\s+is\s+so\s+true)\b/gi, true),
  r("generic.praise", "originality", 0.5, "Generic praise", /\b(?:(?:this\s+)?deserves\s+(?:more\s+)?recognition|(?:is\s+)?worth\s+sharing|i\s+(?:will\s+)?definitely\s+recommend\s+this|(?:i\s+)?really\s+appreciate\s+the\s+effort|clear\s+and\s+easy\s+to\s+follow|(?:is\s+)?well\s+made|still\s+going\s+strong|never\s+gets\s+old|still\s+(?:a\s+)?(?:banger|slaps|hits)|timeless|legendary|what\s+a\s+legend|goated)\b/gi, true),
  r("generic.reaction", "originality", 0.6, "One-word reaction", /^\s*(?:yes+|yep|yup|yeah|yea|no+|nope|nice+|lol+|lmao+|xd+|haha+|hah|hi+|hello+|hey+|yo+|ok(?:ay)?|wow+|true|real|fr|w|l|this|bump|same|first|ty|thx|gg|oof|bruh|omg|nice\s+one|good\s+one|good\s+idea|cool)\s*[.!?]*\s*$/gi, true),
  // A few common non-English generic reactions.
  r("generic.praise", "originality", 0.5, "Generic praise", /\b(?:qu[eé]\s+rico|muy\s+bueno|qu[eé]\s+bueno|buen\s+video|trop\s+bien|super\s+vid[eé]o|sehr\s+gut|tolles\s+video|muito\s+bom|ottimo\s+video|bravo)\b/gi, true),
  r("generic.fragment", "originality", 0.15, "Empty filler", /\b(?:very|so|really|truly|just|bro|man|dude|guys|omg|wow)\b/gi, true),
];

/** Engagement manipulation: bait, manufactured urgency, asks for likes, outrage. */
export const MANIPULATION: PhraseRule[] = [
  r("bait.whos-watching", "manipulation", 0.8, "Asks who is watching", /\b(?:who(?:'s|\s+is|\s+else\s+is)?\s+(?:still\s+)?(?:watching|here|listening|reading)|anyone\s+(?:else\s+)?(?:here|watching|listening)\s+in\s+20\d\d|qui[eé]n\s+(?:lo\s+)?(?:ve|escucha|sigue))\b/gi, true),
  r("bait.only-legends", "manipulation", 0.7, "Flattery bait", /\bonly\s+(?:legends|real\s+ones|true\s+fans|ogs?)\b/gi, true),
  r("bait.like-if", "manipulation", 0.8, "Asks for likes", /\blike\s+(?:this(?:\s+comment)?\s+)?(?:if|so)\b|\blike\s+if\s+you\b|\bif\s+you\s+(?:agree|want)[^.!?]{0,40}\blike\b|\bso\s+(?:others|more\s+people)\s+(?:can\s+)?see\b/gi, true),
  r("bait.comment-below", "manipulation", 0.5, "Asks for comments", /\b(?:comment\s+below|drop\s+an?\s+\S+|let\s+me\s+know\s+in\s+the\s+comments|agree\s*\?|fight\s+me|thoughts\s*\?\s*$)/gi, true),
  r("bait.share", "manipulation", 0.7, "Manufactured urgency", /\b(?:share\s+(?:this|before)|before\s+(?:it\s+gets|they)\s+delete|wake\s+up(?:\s+people)?|nobody\s+(?:is\s+)?talk(?:s|ing)\s+about|you\s+won'?t\s+believe|most\s+(?:people|founders|of\s+you)\s+will\s+(?:scroll|ignore))/gi, true),
  r("bait.hot-take", "manipulation", 0.4, "Provocation", /\bhot\s+take\b|\bunpopular\s+opinion\s*:\s*\S+\s+is\s+(?:trash|dead)|\bis\s+a\s+dinosaur\b/gi, true),
  r("bait.first", "manipulation", 0.8, "\"First\"", /^\s*(?:first|1st|early(?:\s+gang)?|here\s+before\s+\S+)\s*[!.]*\s*$/gi, true),
  r("bait.3am", "manipulation", 0.5, "Who-else bait", /\bwho\s+else\b|\bat\s+3\s?am\b/gi, true),
  r("bait.whoever-reads", "manipulation", 0.6, "Chain-letter bait", /\b(?:whoever\s+(?:is\s+)?read(?:s|ing)\s+this|if\s+you(?:'re|\s+are)\s+reading\s+this)\b/gi, true),
  // Promotion and scams.
  r("spam.self-promo", "manipulation", 0.9, "Self-promotion", /\b(?:link\s+in\s+(?:my\s+)?(?:bio|profile|channel)|check\s+(?:out\s+)?my\s+(?:channel|profile|bio|cover|page)|on\s+my\s+channel|subscrib(?:e|ed)\s+to\s+(?:me|my)|would\s+mean\s+the\s+world\s+if\s+you\s+subscribed)\b/gi, true),
  r("spam.contact", "manipulation", 0.9, "Moves you off-platform", /\b(?:dm\s+me|message\s+me|text\s+me|whats\s?app|telegram|signal\s+me|book\s+a\s+(?:free\s+)?call|(?:on|via|join\s+(?:my|our))\s+discord|send\s+me\s+your\s+(?:user(?:name)?|id|number|email|details))\b|\+\d[\d\s-]{7,}\d/gi, true),
  r("spam.money", "manipulation", 0.8, "Easy-money claim", /\b(?:earn(?:ing|ed)?|ma(?:de|king))\s+\$[\d,.]+k?\s*(?:a|per|every|last|this)\s+(?:day|week|month)|\b10x\s+your\b|\$[\d,.]+\s+a\s+day\s+from\s+home/gi, true),
  r("spam.community", "manipulation", 0.7, "Recruits to a group", /\bwelcome\s+to\s+(?:the\s+)?[\w\s]{2,40}?\s+(?:community|family|group|club)\b|\bjoin\s+(?:my|our)\s+(?:community|group|server)\b/gi, true),
  r("spam.crypto", "manipulation", 0.5, "Investment pitch", /\b(?:crypto|forex|trading\s+signals?|investment\s+manager|bitcoin)\b/gi),
  r("spam.discount", "manipulation", 0.7, "Discount code", /\b\d{1,2}%\s+off\b|\bcode\s+[A-Z0-9]{4,}\b|\bfree\s+trial\b/g, true),
  r("spam.obfuscated-link", "manipulation", 0.7, "Disguised link", /\b[\w-]+\s+dot\s+(?:com|io|net|org|co)\b/gi, true),
  r("spam.testimonial", "manipulation", 0.7, "Scam testimonial", /\b(?:thanks\s+to\s+(?:mrs?|ms|dr)\.?\s+\p{Lu}\w+|god\s+bless\s+(?:her|him))\b/giu, true),
  r("spam.we-help", "manipulation", 0.6, "Sales pitch", /\b(?:we\s+help\s+\w+|our\s+proven\s+\w+|i\s+teach\s+\w+\s+online|i\s+made\s+a\s+course)\b/gi, true),
];

const MONTH = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|o[ck]t(?:ober)?|nov(?:ember)?|dec(?:ember)?|diciembre|enero";
const SPAN = "(?:\\d+|a|one|two|three|four|five|six|seven|eight|nine|ten|twenty)\\s*(?:years?|yrs?|months?|weeks?|days?|hours?|hrs?|minutes?|mins?)";

/**
 * Comment-section rituals: the same thought posted again and again under a video ("recommended to me in 2026",
 * "19 years later", "who's here on Monday?"). Each instance is harmless; a thread of them is noise. They count as
 * repetition, not as bait: nobody is being manipulated.
 */
export const RITUAL: PhraseRule[] = [
  r("ritual.year", "repetition", 0.45, "Year check-in", new RegExp(`\\b(?:in|en|at|from|on)\\s+(?:(?:${MONTH})\\s+)?20\\d\\d\\s*\\??`, "gi"), true),
  r("ritual.date", "repetition", 0.5, "Date check-in", new RegExp(`\\b(?:(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${MONTH})|(?:${MONTH})\\s+\\d{1,2}(?:st|nd|rd|th)?)\\b(?:,?\\s*20\\d\\d)?(?:,*\\s*\\d{1,2}\\s*(?:am|pm))?|\\bon\\s+(?:this\\s+|a\\s+)?(?:random\\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\\b`, "gi"), true),
  r("ritual.recommended", "repetition", 0.55, "\"Got this recommended\"", /\b(?:(?:just|randomly|actually|really)\s+)*(?:got\s+|get\s+|being\s+|was\s+)?(?:this\s+)?(?:(?:video|vid|song)\s+)?(?:randomly\s+)?(?:recomm?end(?:ed|s)?\b|recomended\b|suggest(?:ed|s)?\b(?:\s+by\s+\w+)?|pops?\s+up\b|popped\s+up\b)(?:\s+(?:to|for)\s+(?:me|you|us))?(?:\s+(?:list|page|feed))?|\bin\s+my\s+(?:recommended|recommendations|feed)(?:\s+(?:list|page))?|\byoutube\s+(?:really\s+|just\s+)?recomm?ended\b|\bthe\s+algorithm\b/gi, true),
  r("ritual.time-since", "repetition", 0.5, "\"N years later\"", new RegExp(`\\b${SPAN}\\s+(?:later|ago|passed|late)\\b|\\bafter\\s+${SPAN}\\b|\\b(?:video|vid|song|this|it)\\s+(?:is|turns?|became|becomes)\\s+(?:now\\s+)?${SPAN}\\s+old\\b|^\\s*${SPAN}\\s*[.!]*\\s*$`, "gi"), true),
  r("ritual.who-here", "repetition", 0.6, "\"Who's here…\"", new RegExp(`\\b(?:who(?:'s|\\s+is|\\s+else\\s+is)?\\s+(?:here|watching)\\s+(?:because|after|from|on|in|before)|anyone\\s+(?:else\\s+)?(?:from|in|here|who|on)\\b|we\\s+all\\s+are\\s+present|(?:i'?m\\s+)?here\\s+in\\s+(?:${MONTH})\\b|(?:i\\s+)?replied\\s+(?:to\\s+(?:you|u)\\s+)?(?:after\\s+)?\\d+|\\bhere\\s+(?:after|because\\s+of)\\b)`, "gi"), true),
];

/** Patterns common in generic, synthetic writing. Signals, not proof of authorship. */
export const SYNTHETIC: PhraseRule[] = [
  r("synthetic.great-question", "synthetic", 0.5, "Formulaic opener (\"Great question!\")", /^\s*(?:great|what\s+an?\s+(?:great|wonderful|fantastic|excellent|interesting))\s+question\s*[!.]/gi, true),
  r("synthetic.important-to-note", "synthetic", 0.45, "\"It's important to…\"", /\bit'?s\s+(?:important|crucial|essential|worth)\s+(?:to\s+)?(?:note|remember|consider|noting|mentioning)\b/gi, true),
  r("synthetic.crucial-role", "synthetic", 0.35, "Stock phrasing (\"plays a role\")", /\bplays?\s+an?\s+(?:crucial|key|vital|pivotal|important|significant)?\s*role\b|\ba\s+(?:crucial|key|vital)\s+aspect\b|\ball\s+play\s+a\s+role\b/gi, true),
  r("synthetic.tapestry", "synthetic", 0.6, "Stock imagery (\"rich tapestry\", \"delve\")", /\b(?:rich\s+tapestry|tapestry\s+of|delve\s+into|navigate\s+the\s+complexities|ever[- ]evolving\s+landscape|fast[- ]paced\s+world|in\s+today'?s\s+(?:digital|fast)|testament\s+to|game[- ]changer|unlock\s+(?:the|your)\s+(?:full\s+)?potential)\b/gi, true),
  r("synthetic.conclusion", "synthetic", 0.45, "Summary sign-off", /\b(?:in\s+conclusion|ultimately|overall),?\s|\b(?:remember|in\s+the\s+end),\s/gi, true),
  r("synthetic.hope-helps", "synthetic", 0.45, "Assistant sign-off", /\b(?:i\s+hope\s+this\s+helps|hope\s+this\s+helps|happy\s+\w+ing\s*!|good\s+luck\s*!\s*\p{Extended_Pictographic}?\s*$)/giu, true),
  r("synthetic.list-intro", "synthetic", 0.4, "Formulaic list (\"Here are some tips\")", /\b(?:here\s+are\s+(?:some|a\s+few)\s+(?:key\s+)?(?:tips|considerations|factors|things|insights|takeaways)|key\s+takeaways)\b\s*:?/gi, true),
  r("synthetic.depends", "synthetic", 0.5, "Non-answer (\"it depends on your needs\")", /\b(?:(?:the\s+best\s+choice|the\s+decision|it)\s+(?:ultimately\s+)?depends\s+on\s+your\s+(?:specific|unique|individual|team'?s|own)?\s*(?:needs|situation|circumstances|goals|preferences)|everyone\s+(?:learns|is)\s+different(?:ly)?|find\s+what\s+works\s+(?:best\s+)?for\s+you|(?:every|each)\s+\w+\s+is\s+unique|consult\s+(?:with\s+)?a\s+(?:financial|professional|qualified)\s+\w+|your\s+(?:unique|individual|specific)\s+(?:situation|circumstances|needs))\b/gi, true),
  r("synthetic.effusive", "synthetic", 0.45, "Effusive praise", /\b(?:truly|absolutely|incredibly)\s+(?:remarkable|inspiring|incredible|amazing|valuable)|absolute\s+masterpiece|(?:so\s+)?(?:inspiring|rewarding)\s+(?:journey|to\s+see)|your\s+(?:dedication|passion|attention\s+to\s+detail|journey)|(?:valuable|great)\s+insights|thank\s+you\s+for\s+sharing\s+(?:your|this)\s+(?:knowledge|journey|insights)|with\s+the\s+world|is\s+(?:so\s+)?inspiring|incredibly\s+inspiring|wishing\s+you\s+(?:continued\s+)?success|perfect\s+blend\s+of|engaging\s+and\s+accessible|(?:truly|really)\s+impressive|in\s+such\s+an?\s+\w+\s+and\s+\w+\s+(?:manner|way)\b/gi, true),
  r("synthetic.both-excellent", "synthetic", 0.45, "Balanced non-answer", /\bboth\s+\w+\s+and\s+\w+\s+are\s+(?:excellent|great)\s+choices\b|\bwhether\s+you'?re\s+an?\s+\w+\s+or\s+(?:an?\s+)?\w+/gi, true),
  r("synthetic.cheerleading", "synthetic", 0.35, "Cheerleading", /\b(?:don'?t\s+give\s+up|stay\s+consistent|don'?t\s+be\s+afraid\s+to\s+(?:fail|make\s+mistakes)|with\s+(?:a\s+little\s+)?patience|can'?t\s+wait\s+to\s+try|let'?s\s+all|mistakes\s+are\s+part\s+of|consistency\s+is\s+key|best\s+practices|smart\s+financial\s+move|exciting\s+and\s+rewarding|simple\s+pleasures|remind\s+us\s+to\s+be\s+grateful)\b/gi, true),
  r("synthetic.generic-advice", "synthetic", 0.35, "Advice with no specifics", /\b(?:make\s+sure\s+your\s+settings\s+are\s+optimi[sz]ed|keep\s+an\s+eye\s+on|consider\s+using\s+an?\s+\w+|surround\s+yourself\s+with|focus\s+on\s+what\s+works|it'?s\s+always\s+a\s+good\s+idea|a\s+powerful\s+tool|many\s+(?:benefits|factors)|(?:political|social),?\s+(?:social,?\s+)?and\s+economic|fascinating\s+and\s+complex|debated\s+for\s+centuries|many\s+factors\s+at\s+play|combination\s+of\s+these\s+factors|offers?\s+memory\s+safety|blazing[- ]fast|can\s+be\s+a\s+(?:great|good|smart|viable)\s+(?:option|choice|move)|(?:there\s+are\s+)?several\s+factors|is\s+known\s+for\s+its|(?:are|is)\s+(?:both\s+)?(?:great|excellent|solid)\s+choices?|the\s+most\s+important\s+thing\s+is\s+to|(?:start\s+\w+ing\s+)?and\s+have\s+fun|whichever\s+you\s+choose|the\s+right\s+choice\s+for\s+you)\b/gi, true),
];

/** Structural tells, measured on the whole text (see signals.ts). */
export const STRUCTURE = {
  emojiBullets: /^\s*[✅✔️🔹🔸👉➡️•]\s*\S/gmu,
  boldHeaders: /^\s*(?:\d+\.|[-*])\s*\*\*[^*]+\*\*\s*[–—:-]/gm,
  signoffEmoji: /[🚀✨🙏🌟💪🙌🌍🍞😊]\s*$/u,
};

/** Reasoning and evidence markers. */
export const REASONING = /\b(?:because|since|so\s+that|which\s+(?:is\s+)?(?:why|means)|that'?s\s+why|this\s+means|for\s+example|e\.g\.|i\.e\.|the\s+(?:trick|reason|catch|fix)\s+(?:is|was)|if\s+\w+[^.?!]{0,60}\b(?:then|you'?ll|it'?ll|you)\b|otherwise|instead|but\s+(?:you|it|if)|unless|in\s+practice|which\s+is\s+what|turns\s+out|proof|research|study|studies|according\s+to|source|measured|benchmark|tested|in\s+my\s+experience)\b/gi;

/** First-hand experience: a person reporting what happened to them. */
export const EXPERIENCE = /\b(?:i|we|my|mine|our)\s+(?:\w+\s+){0,2}(?:did|tried|had|went|used|wrote|made|played|passed|ran|process|learned|moved|got|lost|found|turned|regretted|switched|built|saw|fixed|bought|spent|teach)\b|\b(?:happened\s+(?:to\s+me|yesterday)|last\s+(?:week|month|year)|years?\s+ago|for\s+(?:\d+|six|two|three|eight)\s+(?:months|years|weeks))\b/gi;
