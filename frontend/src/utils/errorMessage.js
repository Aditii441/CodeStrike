export default function errorMessage(error, fallback = 'Request failed') {
  const data = error.response?.data;
  return typeof data === 'string' ? data :
    typeof data?.message === 'string' ? data.message :
    typeof data?.error === 'string' ? data.error : fallback;
}
