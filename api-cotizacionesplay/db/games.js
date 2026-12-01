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
];

// Cache de precios (simula una tabla de precios)
export const pricesCache = new Map();

// Cooldowns por juego (últimas actualizaciones)
export const lastUpdates = new Map();
