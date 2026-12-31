import { source } from "@/lib/source";
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from "fumadocs-ui/page";
import { notFound } from "next/navigation";
import { getMDXComponents } from "@/mdx-components";
import { moved } from "@/lib/moved.mjs";
import type { Metadata } from "next";

export default async function Page(props: {
  params: Promise<{ slug?: string[] }>;
}) {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) {
    const to = moved[params.slug?.join("/") ?? ""];
    if (!to) notFound();
    return (
      <main className="p-8">
        <meta httpEquiv="refresh" content={`0;url=/docs/${to}/`} />
        <a href={`/docs/${to}/`}>Страница переехала</a>
      </main>
    );
  }

  const MDX = page.data.body;

  return (
    <DocsPage toc={page.data.toc} full={page.data.full}>
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription>{page.data.description}</DocsDescription>
      <DocsBody>
        <MDX components={getMDXComponents()} />
      </DocsBody>
    </DocsPage>
  );
}

export function generateStaticParams() {
  return [...source.generateParams(), ...Object.keys(moved).map((old) => ({ slug: old.split("/") }))];
}

export async function generateMetadata(props: {
  params: Promise<{ slug?: string[] }>;
}): Promise<Metadata> {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) {
    if (!moved[params.slug?.join("/") ?? ""]) notFound();
    return { title: "Страница переехала", robots: { index: false } };
  }

  return {
    title: page.data.title,
    description: page.data.description,
  };
}
