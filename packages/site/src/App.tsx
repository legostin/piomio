import type { Lang } from "../site.config";
import { LangContext, translator } from "./i18n";
import { AudiencePage, AudiencesTeaser } from "./sections/Audiences";
import { Faq, Footer, Install, Integrations, Iphone, Security } from "./sections/Sections";
import { Features } from "./sections/Features";
import { FlowExplorer } from "./sections/FlowExplorer";
import { FlowsPage } from "./sections/Flows";
import { ServerGuide } from "./sections/ServerGuide";
import { Stage } from "./sections/Stage";
import { TopBar } from "./sections/TopBar";
import { Attention, Machines, Personal, Ways, Window } from "./sections/Work";
import { DocsPage } from "./docs/DocsPage";
import { docHref, type DocPageData } from "./docs/page";
import { data } from "./data";
import { isAudience, type Page } from "./pages";

export function App({ lang, page = "home", doc }: { lang: Lang; page?: Page; doc?: DocPageData }) {
  return (
    <LangContext.Provider value={{ lang, t: translator(lang) }}>
      <TopBar page={page} hrefFor={doc && ((l) => docHref(data.base, l, doc.prefix, doc.slug))} />
      <main>
        {page === "docs" && doc ? (
          <DocsPage data={doc} />
        ) : page === "server" ? (
          <ServerGuide />
        ) : page === "flows" ? (
          <FlowsPage />
        ) : isAudience(page) ? (
          <AudiencePage id={page} />
        ) : (
          <>
            <Stage />
            <FlowExplorer />
            <AudiencesTeaser />
            <Features />
            <Machines />
            <Security />
            <Ways />
            <Personal />
            <Integrations />
            <Iphone />
            <Window />
            <Attention />
            <Faq />
            <Install />
          </>
        )}
      </main>
      <Footer />
    </LangContext.Provider>
  );
}
