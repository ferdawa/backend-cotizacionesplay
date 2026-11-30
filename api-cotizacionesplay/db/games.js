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
    image:
      "https://images.unsplash.com/photo-1552820728-8b83bb6b773f?w=400&h=600&fit=crop",
  },
  {
    id: 4,
    name: "Spider-Man 2",
    platform: "PS5",
    aliases: ["Marvel's Spider-Man 2"],
    image:
      "https://images.unsplash.com/photo-1531171673193-06a2b44c8e85?w=400&h=600&fit=crop",
  },
];

// Cache de precios (simula una tabla de precios)
export const pricesCache = new Map();

// Cooldowns por juego (últimas actualizaciones)
export const lastUpdates = new Map();
