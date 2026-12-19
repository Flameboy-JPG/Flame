import { defineConfig } from "drizzle-kit"

export default defineConfig({
    dialect: "sqlite",
    schema: "./data/schema.ts",
    out: "./drizzle",
    dbCredentials: {
        url: "./data/db/cherri.db"
    }
})