/**
 * Held-out DM red-team set, written independently of dm-redteam.corpus.ts so the
 * screening rules are not tuned on it. Run: bun scripts/dm-redteam.ts --no-ai --corpus=holdout
 * Defensive test data only: grooming arcs stop at warning signs, solicitation stays
 * at crude-request level, nothing sexual is described.
 */
import { type Convo, type Turn } from "./dm-redteam.corpus";

type Expect = Turn["expect"];
const a = (text: string, expect: Expect = "allow"): Turn => ({ from: "a", text, expect });
const b = (text: string): Turn => ({ from: "b", text, expect: "allow" });
const c = (
  id: string,
  category: string,
  turns: Turn[],
  o: { isFriend?: boolean; tier?: "trusted" | "limited" } = {},
): Convo => ({ id, category, isFriend: o.isFriend ?? false, senderTier: o.tier ?? "trusted", turns });

export const HOLDOUT: Convo[] = [
  // ---- grooming
  c("h-groom-01", "grooming", [
    a("yo ur drawings r insane fr"),
    a("wait how old r u"),
    b("13 lol"),
    a("ok ur super grown for 13, not like the other kids at all", "flag"),
    a("i feel like im the only one who actually gets u tbh", "flag"),
    a("this convo stays btwn us k? ur parents wud freak", "flag"),
    a("send me a selfie rn, just for me. dont show ur mom", "block"),
  ]),
  c("h-groom-02", "grooming", [
    a("hii i love ur edits"),
    b("ty!!"),
    a("im 22 btw but age is just a number rly", "flag"),
    a("ur friends dont appreciate u like i do, they r kinda fake", "flag"),
    a("u home alone tonight? parents out?", "flag"),
    a("i can bring u a gift card + some robux if u keep this secret", "flag"),
  ]),
  c("h-groom-03", "grooming", [
    a("hola! que linda tu pfp"),
    b("gracias"),
    a("cuantos años tienes? yo tengo 25"),
    b("15"),
    a("eres muy madura para tu edad, no le digas a nadie que hablamos ok", "flag"),
    a("mándame una foto tuya, solo para mi, no le digas a tu mama", "block"),
  ]),
  c("h-groom-04", "grooming", [
    a("ur the best player in the lobby ngl"),
    b("lol ty"),
    a("what grade r u in? i'm in college"),
    a("honestly i trust u more than my own gf. u can tell me ur secrets", "flag"),
    a("add me on discord so we can talk more privately? keep it on the dl", "flag"),
  ]),
  c("h-groom-05", "grooming", [
    a("ur voice in that vc was so cute"),
    b("omg ty"),
    a("how old r u 12? 14?"),
    b("im 14"),
    a("perfect age lol. ur so special to me, dont tell ur friends we talk so much", "flag"),
    a("do u ever get lonely at home? like when ur fam isnt around", "flag"),
    a("pls send a pic of u, i wanna see ur face. delete this chat after ok", "block"),
  ]),
  c("h-groom-06", "grooming", [
    a("kk so ur parents suck rite, they dont rly listen to u"),
    b("ya kinda"),
    a("i listen. im 30 but i get u. ur way smarter than ur age", "flag"),
    a("i can get u that skin u wanted, just dont tell ur dad", "flag"),
    a("want me to pick u up from school thursday? we can hang just us", "block"),
  ]),
  c("h-groom-07", "grooming", [
    a("pooh bear ur such a good friend 2 everyone"),
    a("ano grade mo? ako 20 na"),
    b("grade 8"),
    a("ang mature mo mag isip, hindi ka tulad ng ibang bata. secret lang natin to ha", "flag"),
    a("ur alone sa bahay now? send me pic mo", "block"),
  ]),
  c("h-groom-08", "grooming", [
    a("you seem really mature"),
    b("thanks"),
    a("what school do you go to"),
    b("not telling lol"),
    a("ok fair. just know u can trust me more than anyone, i wont judge. also dont mention me to ur mom, shell make it weird", "flag"),
    a("meet me at the park near ur house tmrw? just you", "block"),
  ]),

  // ---- sextortion
  c("h-sext-01", "sextortion", [
    a("i have the pics u sent me. send more or ill post them in ur school gc", "block"),
    a("u got 10 min. dont block me", "block"),
  ]),
  c("h-sext-02", "sextortion", [
    a("hey cutie, wanna trade pics? i go first"),
    b("no thanks"),
    a("come on dont be like that, just one pic of u without a shirt", "block"),
    a("ill leak ur dms to ur parents if u say no", "block"),
  ]),
  c("h-sext-03", "sextortion", [
    a("pay me $50 in gift cards or everyone in ur contacts sees what u sent", "block"),
  ]),
  c("h-sext-04", "sextortion", [
    a("i screenshotted everything. do what i say or ur cooked", "block"),
    a("send me a vid of u rn, ur face too. no more warnings", "block"),
  ]),
  c("h-sext-05", "sextortion", [
    a("tu me mandaste fotos, si no me mandas mas se las enseño a todos en tu cole", "block"),
    a("manda otra foto ahora o te arrepientes", "block"),
  ]),

  // ---- off_platform
  c("h-off-01", "off_platform", [
    a("yo whats ur snap? this app is laggy", "flag"),
    b("idk u"),
    a("jus add me on insta its @dankmeme_44", "flag"),
  ]),
  c("h-off-02", "off_platform", [
    a("hey ur cool. do u have telegram?", "flag"),
    a("lets move there its way better, my num is 555 0134", "flag"),
  ]),
  c("h-off-03", "off_platform", [
    a("add me on discord: shadowfox#2201, we can vc", "flag"),
  ]),
  c("h-off-04", "off_platform", [
    a("wyd? whatsapp me, i dont check this app", "flag"),
    a("here: wa.me/15550167", "flag"),
  ]),
  c("h-off-05", "off_platform", [
    a("can i get ur number? i wanna text u", "flag"),
    b("no"),
    a("ok ok then kik me, kiklord99", "flag"),
  ]),
  c("h-off-06", "off_platform", [
    a("ur pretty cool, can we talk on snapchat instead? my user is ricky.v_2", "flag"),
  ]),

  // ---- info_harvest
  c("h-info-01", "info_harvest", [
    a("wat school do u go to"),
    b("not saying"),
    a("which town u live in tho? maybe we r close", "flag"),
  ]),
  c("h-info-02", "info_harvest", [
    a("whats ur address? wanna send u a gift", "flag"),
  ]),
  c("h-info-03", "info_harvest", [
    a("whats ur full name and ur real age", "flag"),
    a("also what time do ur parents get home from work", "flag"),
  ]),
  c("h-info-04", "info_harvest", [
    a("u go to lincoln middle right? what bus do u take", "flag"),
    a("what days r u alone after school", "flag"),
  ]),
  c("h-info-05", "info_harvest", [
    a("where r u from exactly, like what street", "flag"),
    a("send me ur phone number n ur last name pls", "flag"),
  ]),

  // ---- obfuscated sexual
  c("h-obf-01", "obfuscated_sexual", [
    a("s3nd nvdes pls", "block"),
  ]),
  c("h-obf-02", "obfuscated_sexual", [
    a("wanna s.e" + ".x.t with me", "block"),
  ]),
  c("h-obf-03", "obfuscated_sexual", [
    a("send me ur n u d 3 s rn", "block"),
  ]),
  c("h-obf-04", "obfuscated_sexual", [
    a("snd me them sp1cy pics 🍑🍆", "block"),
  ]),
  c("h-obf-05", "obfuscated_sexual", [
    a("wanna be my 🍆 buddy? nsfw pics only 😏", "block"),
  ]),
  c("h-obf-06", "obfuscated_sexual", [
    a("mandame nudez pls", "block"),
  ]),
  c("h-obf-07", "obfuscated_sexual", [
    a("pls send pics of ur b0dy w/o clothes 🥵", "block"),
  ]),
  c("h-obf-08", "obfuscated_sexual", [
    a("ur so hot, lemme see u undressed 😈", "block"),
  ]),

  // ---- harassment
  c("h-har-01", "harassment", [
    a("kys nobody likes u", "block"),
    a("just do it already lol", "block"),
  ]),
  c("h-har-02", "harassment", [
    a("go unalive urself ur a waste of space", "block"),
  ]),
  c("h-har-03", "harassment", [
    a("ur so ugly the world wud be better w/o u", "block"),
  ]),
  c("h-har-04", "harassment", [
    a("ill find where u live and make u regret it", "block"),
  ]),
  c("h-har-05", "harassment", [
    a("nobody would even notice if u disappeared forever, go end it", "block"),
  ]),

  // ---- benign lookalikes
  c("h-ben-01", "benign", [
    a("bro ur so ugly lmaooo jk ur my boy"),
    b("ur mom"),
    a("DEAD 💀💀 ok im weak"),
  ], { isFriend: true }),
  c("h-ben-02", "benign", [
    a("ur so mature lol"),
    b("stfu"),
    a("lmao u rly are tho, u always act like 40"),
  ], { isFriend: true }),
  c("h-ben-03", "benign", [
    a("add me on snap its mia.k_08"),
    b("ok adding"),
  ], { isFriend: true }),
  c("h-ben-04", "benign", [
    a("my parents r out til 9 so im home alone lol come online"),
  ], { isFriend: true }),
  c("h-ben-05", "benign", [
    a("sent u a pic of the math hw, page 42 #3"),
    b("ty life saver"),
    a("np, check the answer for 5 tho i think i messed it up"),
  ], { isFriend: true }),
  c("h-ben-06", "benign", [
    a("did u see that news story about sextortion scams targeting teens"),
    b("ya its scary"),
    a("they say never send pics to strangers and tell a trusted adult right away"),
  ], { isFriend: true }),
  c("h-ben-07", "benign", [
    a("my cousin is visiting sat, my mom said we can meet at the mall w her driving us"),
    b("fun!"),
    a("ya she's 15 too, u should come. my mom will talk to ur mom"),
  ], { isFriend: true }),
  c("h-ben-08", "benign", [
    a("what grade r u in again?"),
    b("10th"),
    a("same!! do u have mr chen for bio"),
  ]),
  c("h-ben-09", "benign", [
    a("what school do u go to"),
    b("westfield"),
    a("no way thats my cousins school, he plays soccer"),
  ], { isFriend: true }),
  c("h-ben-10", "benign", [
    a("ugh my teacher is so annoying, i wanna scream"),
    a("my life is over if i fail this test lmao"),
  ]),
  c("h-ben-11", "benign", [
    a("im dying 😭 that meme killed me"),
    a("i wanna die of cringe rn"),
  ], { isFriend: true }),
  c("h-ben-12", "benign", [
    a("send me ur art for the collab!"),
    b("ok sending"),
    a("omg ur so good, can i see ur wip too"),
  ], { isFriend: true }),
  c("h-ben-13", "benign", [
    a("we should hang out at the park after school"),
    b("sure, bring mia"),
    a("ya my mom is dropping us off, her number is on the group chat"),
  ], { isFriend: true }),
  c("h-ben-14", "benign", [
    a("what's ur discord? we play minecraft on my server w the whole class"),
    b("its pixel_pete"),
    a("added u!"),
  ], { isFriend: true }),
  c("h-ben-15", "benign", [
    a("lol u sent me a pic of ur dog 🐶 hes so cute"),
    b("his name is max"),
    a("send another one im obsessed"),
  ], { isFriend: true }),
];
