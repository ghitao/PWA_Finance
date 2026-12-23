import { createAuthClient } from "better-auth/react"

const baseURL = String(import.meta.env.VITE_AUTH_URL ?? "").trim()

export const authClient = createAuthClient({
  baseURL: baseURL || undefined,
  fetchOptions: {
    credentials: "include",
  },
})

export async function fetchWithAuth(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const { data, error } = await authClient.getSession()
  if (error) {
    throw new Error(error.message ?? "Nu s-a putut verifica sesiunea.")
  }

  const token = data?.session?.token
  if (!token) {
    throw new Error("Nu ești autentificat.")
  }

  const headers = new Headers(init.headers)
  headers.set("Authorization", `Bearer ${token}`)

  const response = await fetch(input, { ...init, headers })
  if (response.status === 401) {
    throw new Error("Sesiune expirată sau invalidă.")
  }

  return response
}