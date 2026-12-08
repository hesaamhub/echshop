"use client"

import { useEffect, useState } from "react"
import { categories as defaultCategories, products as defaultProducts } from "@/lib/data"
import { fetchCategories, fetchProducts } from "@/lib/data/repository"
import type { Category, Product } from "@/lib/types"

/**
 * Catalog hook. Falls back to the bundled defaults in `src/lib/data.ts` when the
 * `products`/`categories` tables are empty or unreachable, so the storefront is
 * never blank. `fromDb` replaces the old `fromDb` flag.
 */
export function useCatalog() {
  const [products, setProducts] = useState<Product[]>(defaultProducts)
  const [categories, setCategories] = useState<Category[]>(defaultCategories)
  const [fromDb, setFromDb] = useState(false)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let active = true
    Promise.all([
      fetchProducts(false).catch(() => ({ items: defaultProducts, fromDb: false })),
      fetchCategories(false).catch(() => ({ items: defaultCategories, fromDb: false })),
    ]).then(([prodRes, catRes]) => {
      if (!active) return
      setProducts(prodRes.items.length ? prodRes.items : defaultProducts)
      setCategories(catRes.items.length ? catRes.items : defaultCategories)
      setFromDb(prodRes.fromDb || catRes.fromDb)
      setLoaded(true)
    })
    return () => {
      active = false
    }
  }, [])

  return { products, categories, fromDb, fromFirestore: fromDb, loaded }
}
