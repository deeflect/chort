import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

// Guides and alternatives pages. Frontmatter carries the head (title, description, JSON-LD) and the listing on /guides.
const articles = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/articles' }),
  schema: z.object({
    title: z.string(),
    description: z.string(),
    imageAlt: z.string(),
    h1: z.string(),
    crumb: z.object({ href: z.string(), label: z.string(), current: z.string() }),
    updated: z.string(),
    list: z.object({ title: z.string(), description: z.string(), order: z.number() }),
    moreTitle: z.string(),
    more: z.array(z.string()),
    jsonld: z.record(z.string(), z.unknown()),
  }),
});

export const collections = { articles };
