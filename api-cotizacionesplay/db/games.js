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
];

// Cache de precios (simula una tabla de precios)
export const pricesCache = new Map();

// Cooldowns por juego (últimas actualizaciones)
export const lastUpdates = new Map();
