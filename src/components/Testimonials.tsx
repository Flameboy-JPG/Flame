import type { ComponentType, ReactNode } from "react";
import * as MarqueeModule from "react-fast-marquee";
import { Quote } from "lucide-react";
import { assetUrl } from "../lib/assetUrl";

const getMarqueeComponent = (): ComponentType<{
  children: ReactNode;
  pauseOnHover?: boolean;
}> => {
  if (!MarqueeModule) return "div" as any;

  if ("default" in MarqueeModule) {
    const nestedDefault = (MarqueeModule as any).default;
    if (nestedDefault && "default" in nestedDefault) {
      return nestedDefault.default;
    }
    return nestedDefault;
  }

  return MarqueeModule as any;
};

const Marquee = getMarqueeComponent();

interface Testimonial {
  author: string;
  message: string;
  pfp: string;
}

const testimonials: Testimonial[] = [
  {
    author: "snake • Vortex Jr. Moderator",
    message: "cherri is prob one of the best proxy/game site ive ever seen",
    pfp: "snake.webp",
  },
  {
    author: "Evicly • Owner of Vortex Chat",
    message:
      "Cherri is one of, if not the most modern proxy site. It has all the latest feature, good speeds, smooth UI, and overall just works",
    pfp: "evicly.webp",
  },
  {
    author: "Technonyte • Owner of VAPOR",
    message: "chair e",
    pfp: "tech.webp",
  },
  {
    author: "ZXS • Owner of Luna",
    message: "cherri is clean imo",
    pfp: "zxs.webp",
  },
  {
    author: "Divine • Owner of Starlight",
    message: "cute lil site",
    pfp: "divine.webp",
  },
  {
    author: "TestUser • Co-Owner of Hydra Network",
    message: "i like cherri because it is ugly",
    pfp: "testuser.webp",
  },
  {
    author: "JOSH • User",
    message: "i like cherries",
    pfp: "josh.webp",
  },
  {
    author: "4xmq • Owner of Fern",
    message: "cherri, like cherry ice cream? delicious",
    pfp: "4xmq.webp",
  },
  {
    author: "ap5z • Owner of Lucide",
    message: "cherri has upgraded my unblocking experience",
    pfp: "ap5z.webp",
  },
  {
    author: "Jayy • Dev at Nautilus Labs",
    message: "too much [inappropriate material] in shrek 2",
    pfp: "jayy.webp",
  },
  {
    author: "CompactAI • Dev at Nautilus Labs",
    message:
      "Cherri brings in very smart and intelligent children. I bring in not as smart people. https://huggingface.co/CompactAI-O",
    pfp: "compact.webp",
  },
  {
    author: "carbon06 • A guy",
    message: "i love x8r's cherries",
    pfp: "carbon.webp",
  },
  {
    author: "NC • Owner of Shadow",
    message: "i like cherries (nc's version)",
    pfp: "nc.webp",
  },
  {
    author: "Veteraning • Owner of Krypton",
    message:
      "this site is very good it makes me jealous. also very underrated.",
    pfp: "vet.webp",
  },
  {
    author: "duderucool • Owner of Flux",
    message: "el cherri is el good",
    pfp: "duderucool.webp",
  },
  {
    author: "NebuLord • Owner of NebuliOS",
    message: "Cherri got me through 6-7 years of white room torture. 10/10",
    pfp: "nebulord.webp",
  },
  {
    author: "Lunza • User",
    message: "rip franklin saint you would've loved unblocked sites",
    pfp: "lunza.webp",
  },
  {
    author: "Beetlejuice • Vortex Jr. Mod",
    message:
      "i love finally being able to cherri pick the web your school blocked",
    pfp: "beetlejuice.webp",
  },
  {
    author: "jrdn • Owner of Celestial",
    message:
      "cherri is a REALLY great competitor to sites like lucide, fern, and even celestial! (cannot be beaten trust)",
    pfp: "jrdn.webp",
  },
  {
    author: "m",
    message: "the huzz came to me when i had unblocked sites",
    pfp: "m.webp",
  },
  {
    author: "spark • CEO of Cloudflare",
    message: "cherri chat has the best community ever",
    pfp: "spark.webp"
  },
  {
    author: "Bull-33 • YouTuber",
    message: "I post this website on YT for a reason 🔥",
    pfp: "bull33.webp",
  },
  {
    author: "ODXD • User",
    message: "Cherri on top",
    pfp: "odxd.webp",
  },
];

export default function Testimonials() {
  return (
    <Marquee pauseOnHover>
      {testimonials.map((t, index) => {
        const [name, role] = t.author.split(" • ");
        return (
          // One height for every card, and the byline first: every card then
          // starts the same way whatever the quote's length, and the marquee's
          // row does not jump as short and long ones pass.
          <figure
            key={index}
            className="mx-2 flex h-30 w-80 flex-col gap-2 rounded-xl border border-(--border-4) bg-(--bg-2) p-3 text-left"
          >
            <figcaption className="flex items-center gap-2">
              <img
                src={assetUrl(`assets/img/testimonials/${t.pfp}`)}
                className="h-6 w-6 shrink-0 rounded-full border border-(--border-4) object-cover"
                alt=""
                width={24}
                height={24}
                loading="lazy"
                decoding="async"
              />
              <span className="min-w-0 truncate text-xs font-semibold text-(--bright-text)">
                {name}
              </span>
              {role && (
                <span className="min-w-0 truncate text-[11px] text-(--text-muted)">
                  {role}
                </span>
              )}
              <Quote size={14} className="ml-auto shrink-0 text-(--accent)" aria-hidden />
            </figcaption>
            <blockquote className="line-clamp-3 text-sm leading-snug text-(--text)">
              {t.message}
            </blockquote>
          </figure>
        );
      })}
    </Marquee>
  );
}
