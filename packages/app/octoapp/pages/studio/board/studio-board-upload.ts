import { BoardUploadedImage } from "@opencode-ai/core/studio-board"

export async function prepareBoardImageUpload(file: File) {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error(`读取 ${file.name} 失败`))
    reader.onerror = () => reject(new Error(`读取 ${file.name} 失败`))
    reader.readAsDataURL(file)
  })
  const size = await new Promise<{ width: number; height: number }>((resolve, reject) => {
    const image = new Image()
    image.onload = () => image.naturalWidth > 0 && image.naturalHeight > 0
      ? resolve({ width: image.naturalWidth, height: image.naturalHeight })
      : reject(new Error(`${file.name} 不是有效图片`))
    image.onerror = () => reject(new Error(`${file.name} 不是有效图片`))
    image.src = data
  })
  return BoardUploadedImage.parse({ id: crypto.randomUUID(), name: file.name, url: data, mime: file.type, ...size })
}
