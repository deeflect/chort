// Outbound targets. Empty until Dee fills them; an empty one renders href="#".
export const links = {
  repo: 'https://github.com/deeflect/chort',
  download: '/download',
  changelog: '/changelog',
  guides: '/guides',
  author: 'https://www.deeflect.com/?utm_source=chort&utm_medium=footer',
  deeGithub: 'https://github.com/deeflect',
  deeX: 'https://x.com/deeflectcom',
};

export const href = (target: string) => target || '#';
