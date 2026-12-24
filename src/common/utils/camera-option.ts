/** Một lựa chọn của ô lọc Camera, kèm các khu vực camera đó thuộc về. */
export interface CameraOption {
  name: string;
  zoneIds: string[];
}

/** `data` giữ nguyên là danh sách tên (bản FE cũ vẫn dùng được); khu vực của từng camera nằm ở `meta`. */
export function cameraOptionsResponse(cameras: CameraOption[]): {
  data: string[];
  meta: { zoneIds: Record<string, string[]> };
} {
  return {
    data: cameras.map((camera) => camera.name),
    meta: {
      zoneIds: Object.fromEntries(
        cameras.map((camera) => [camera.name, camera.zoneIds]),
      ),
    },
  };
}
