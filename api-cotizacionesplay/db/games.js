// Base de datos simulada en memoria
// Más adelante puedes migrar a PostgreSQL o MongoDB

export const games = [
  {
    id: 1,
    name: "Ghost of Yotei",
    platform: "PS5",
    image: "/static/imagenes/PS5 Ghost Of Yotei Cover.png",
  },
  {
    id: 2,
    name: "Alan Wake 2 Deluxe Edition",
    platform: "PS5",
    aliases: ["Alan Wake II", "Alan Wake 2"],
    image: "/static/imagenes/PS5 Alan Wake 2 Deluxe Cover.png",
  },
  {
    id: 3,
    name: "God of War Ragnarök",
    platform: "PS5",
    aliases: ["God of War Ragnarok"],
    image: "/static/imagenes/PS5 God of war Ragnarok Cover.webp",
  },
  {
    id: 4,
    name: "Spider-Man 2",
    platform: "PS5",
    aliases: ["Marvel's Spider-Man 2"],
    image: "/static/imagenes/PS5 Spider Man 2 Cover.webp",
  },
  {
    id: 5,
    name: "Star Wars: Galactic Racer",
    platform: "PS5",
    aliases: ["Star Wars Galactic Racer"],
    image: "/static/imagenes/PS5 Star Wars Galactic Racer Cover.webp",
  },
  {
    id: 6,
    name: "GTA 6",
    platform: "PS5",
    aliases: ["GTA VI", "Grand Theft Auto VI", "Grand Theft Auto 6"],
    image: "/static/imagenes/PS5 GTA 6 Cover.webp",
  },
  {
    id: 7,
    name: "Marvel's Wolverine",
    platform: "PS5",
    aliases: ["Wolverine", "Marvel Wolverine"],
    image: "/static/imagenes/PS5 Marvel Wolverine Cover.webp",
  },
  {
    id: 8,
    name: "Death Stranding 2: On the Beach",
    platform: "PS5",
    aliases: ["Death Stranding 2", "Death Stranding II"],
    image: "/static/imagenes/PS5 Death Stranding 2 Cover.webp",
  },
  {
    id: 9,
    name: "Monster Hunter Wilds",
    platform: "PS5",
    aliases: ["Monster Hunter: Wilds"],
    image: "/static/imagenes/PS5 Monster Hunter Wilds Cover.webp",
  },
  {
    id: 10,
    name: "Assassin's Creed Shadows",
    platform: "PS5",
    aliases: ["Assassin's Creed: Shadows"],
    image: "/static/imagenes/PS5 Assassins Creed Shadows Cover.webp",
  },
  {
    id: 11,
    name: "Ghost of Yotei Complete Edition",
    platform: "PS5",
    aliases: ["Ghost of Yotei Edición Completa"],
    image: "/static/imagenes/PS5 Ghost Of Yotei Complete Edition Cover.webp",
  },
  {
    id: 12,
    name: "Silent Hill: Townfall",
    platform: "PS5",
    aliases: ["Silent Hill Townfall"],
    image: "/static/imagenes/PS5 Silent Hill Townfall Cover.webp",
  },
  {
    id: 13,
    name: "Helldivers 2",
    platform: "PS5",
    aliases: ["Helldivers II", "HELLDIVERS 2"],
    image: "/static/imagenes/PS5 Helldivers 2 Cover.png",
  },
  {
    id: 14,
    name: "Assassin's Creed Black Flag Resynced",
    platform: "PS5",
    aliases: ["Assassins Creed Black Flag Resynced"],
    image: "/static/imagenes/PS5 Assassins Creed Black Flag Resynced Cover.webp",
  },
  {
    id: 15,
    name: "Minecraft",
    platform: "PS5",
    image: "/static/imagenes/PS5 Minecraft Cover.png",
  },
  {
    id: 16,
    name: "Minecraft",
    platform: "PS4",
    image: "/static/imagenes/PS4 Minecraft Cover.png",
  },
  {
    id: 17,
    name: "The Last of Us Part II Remastered",
    platform: "PS5",
    aliases: [
      "The Last of Us Part 2 Remastered",
      "The Last of Us Parte 2 Remastered",
    ],
    image: "https://media.falabella.com/falabellaCL/142450657_01/public",
  },
  {
    id: 18,
    name: "Elden Ring",
    platform: "PS5",
    image: "https://media.falabella.com/falabellaCL/148486287_01/public",
  },
  {
    id: 19,
    name: "Stellar Blade",
    platform: "PS5",
    image: "https://media.falabella.com/falabellaCL/139490182_01/public",
  },
  {
    id: 20,
    name: "EA Sports FC 26",
    platform: "PS5",
    aliases: ["FC 26"],
    image: "https://media.falabella.com/falabellaCL/157069211_01/public",
  },
  {
    id: 21,
    name: "Astro Bot",
    platform: "PS5",
    image:
      "https://cdn.shopify.com/s/files/1/0856/7049/4507/files/3512be59-e6b7-41bd-9297-56199288f91e-d_nq_np_757341-mlu78302947186_082024-f.jpg?v=1772845328",
  },
  {
    id: 22,
    name: "Metal Gear Solid Delta",
    platform: "PS5",
    aliases: [
      "Metal Gear Solid Delta: Snake Eater",
      "Metal Gear Solid Snake Eater",
    ],
    image: "https://media.falabella.com/falabellaCL/147197285_01/public",
  },
  {
    id: 23,
    name: "Silent Hill f",
    platform: "PS5",
    image:
      "https://cl-cenco-pim-resizer.ecomm.cencosud.com/unsafe/adaptive-fit-in/792x1068/prd-cl/product-medias/1bd2c458-229a-4412-bda0-9b221294273c/MKFEMHZSGM/MKFEMHZSGM-1/1790277859589-MKFEMHZSGM-1-1.jpg",
  },
];

// Cache de precios (simula una tabla de precios)
export const pricesCache = new Map();

// Cooldowns por juego (últimas actualizaciones)
export const lastUpdates = new Map();
