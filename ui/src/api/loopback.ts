/** Whether an address is of this same machine («http://127.0.0.1:47820/…»); «localhost.example.com» is not. */
export const isHere = (address: string): boolean => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/.test(address)
