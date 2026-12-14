import { contact } from '@/site';
import type { LandingGuide } from '@/data/types';
import { mailHref, telHref } from '@/lib/contact';
import { RegisterBand } from '@/components/sections/MoreSections';
import { ArticleBody, RichText } from '@/components/ui/ArticleBody';
import { Disclaimer } from '@/components/ui/Disclaimer';
import { PageHero } from '@/components/ui/PageHero';
import { Section } from '@/components/ui/Section';

/** A hand-written landing page: hero, the written sections with buttons to the form, then the enquiry band. */
export function LandingGuidePage({ g }: { g: LandingGuide }) {
  return (
    <>
      <PageHero crumbs={[{ name: 'Home', path: '/' }, { name: g.crumb, path: `/${g.slug}` }]} label={g.label} title={g.h1} lede={g.lede} />
      <Section id="guide" tone="white">
        <div className="grid max-w-3xl gap-4 text-[17px] text-body [&_h2]:text-heading [&_h3]:text-heading">
          <p className="text-sm">{g.updated}</p>
          {g.sections.map((s, i) => (
            <div key={i} className="grid gap-4">
              <ArticleBody blocks={s.blocks} />
              {s.cta ? <a href="#register" className="btn btn-primary mt-2 justify-self-start">{s.cta}</a> : null}
              {i === 0 && g.contactLine && (telHref() || mailHref()) ? (
                <p className="text-[15px]">
                  {telHref() ? <>Or call <a href={telHref()!} className="link-accent">{contact.phone.display}</a>. </> : null}
                  {mailHref() ? <>Or email <a href={mailHref()!} className="link-accent break-all">{contact.email}</a>.</> : null}
                </p>
              ) : null}
            </div>
          ))}
          <Disclaimer className="mt-4"><RichText text={g.disclaimer} /></Disclaimer>
        </div>
      </Section>
      <RegisterBand />
    </>
  );
}
