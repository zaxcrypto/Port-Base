export interface CuratorMetadata {
  id: string;
  name: string;
  logo: string;
  verified?: boolean;
}

export const CURATOR_REGISTRY: Record<string, CuratorMetadata> = {
  galaxy: {
    id: "galaxy",
    name: "Galaxy Curation",
    logo: "/brand/curators/galaxy.svg",
    verified: true,
  },
  keyrock: {
    id: "keyrock",
    name: "Keyrock",
    logo: "/brand/curators/keyrock.svg",
    verified: true,
  },
  steakhouse: {
    id: "steakhouse",
    name: "Steakhouse Financial",
    logo: "/brand/curators/steakhouse.svg",
    verified: true,
  },
  gauntlet: {
    id: "gauntlet",
    name: "Gauntlet",
    logo: "/brand/curators/gauntlet.svg",
    verified: true,
  },
  bitwise: {
    id: "bitwise",
    name: "Bitwise",
    logo: "/brand/curators/bitwise.svg",
    verified: true,
  },
  dialectic: {
    id: "dialectic",
    name: "Dialectic Meccanico",
    logo: "/brand/curators/dialectic.svg",
    verified: true,
  },
  pangolins: {
    id: "pangolins",
    name: "Pangolins",
    logo: "/brand/curators/pangolins.svg",
    verified: true,
  },
  flowmark: {
    id: "flowmark",
    name: "Flowmark",
    logo: "/brand/curators/flowmark.svg",
    verified: true,
  },
};

export function getCuratorLogo(name: string): string {
  const norm = name.toLowerCase();
  if (norm.includes("galaxy")) return "/brand/curators/galaxy.svg";
  if (norm.includes("keyrock")) return "/brand/curators/keyrock.svg";
  if (norm.includes("steakhouse")) return "/brand/curators/steakhouse.svg";
  if (norm.includes("gauntlet")) return "/brand/curators/gauntlet.svg";
  if (norm.includes("bitwise")) return "/brand/curators/bitwise.svg";
  if (norm.includes("dialectic")) return "/brand/curators/dialectic.svg";
  if (norm.includes("pangolins")) return "/brand/curators/pangolins.svg";
  if (norm.includes("flowmark")) return "/brand/curators/flowmark.svg";
  return "/brand/curators/galaxy.svg";
}

