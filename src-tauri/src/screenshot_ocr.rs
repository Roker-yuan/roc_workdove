use crate::vault::Result;

#[cfg(target_os = "macos")]
pub fn recognize(png: &[u8]) -> Result<String> {
    use objc2::{rc::autoreleasepool, AnyThread};
    use objc2_foundation::{NSArray, NSData, NSDictionary};
    use objc2_vision::{VNImageRequestHandler, VNRecognizeTextRequest, VNRequest};
    autoreleasepool(|_| {
        let request = VNRecognizeTextRequest::new();
        let languages = unsafe { request.supportedRecognitionLanguagesAndReturnError() }
            .map_err(|_| "无法读取系统识别语言。")?;
        let preferred = ["zh-Hans", "zh-Hant", "en-US"]
            .into_iter()
            .filter_map(|tag| {
                languages
                    .iter()
                    .find(|language| language.to_string() == tag)
            })
            .collect::<Vec<_>>();
        if !preferred.is_empty() {
            request.setRecognitionLanguages(&NSArray::from_retained_slice(&preferred));
        }
        let data = NSData::with_bytes(png);
        let options = NSDictionary::new();
        let handler = VNImageRequestHandler::initWithData_options(
            VNImageRequestHandler::alloc(),
            &data,
            &options,
        );
        handler
            .performRequests_error(&NSArray::<VNRequest>::from_slice(&[&request]))
            .map_err(|_| "系统无法识别这张截图。")?;
        Ok(request
            .results()
            .into_iter()
            .flat_map(|items| items.to_vec())
            .filter_map(|item| {
                item.topCandidates(1)
                    .firstObject()
                    .map(|candidate| candidate.string().to_string())
            })
            .collect::<Vec<_>>()
            .join("\n"))
    })
}

#[cfg(target_os = "windows")]
pub fn recognize(png: &[u8]) -> Result<String> {
    use windows::{
        Graphics::Imaging::BitmapDecoder,
        Media::Ocr::OcrEngine,
        Storage::Streams::{DataWriter, InMemoryRandomAccessStream},
        Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
    };
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe {
                RoUninitialize();
            }
        }
    }
    unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(|_| "无法启动本地文字识别。")?;
    let _apartment = Apartment;
    let engine = OcrEngine::TryCreateFromUserProfileLanguages()
        .map_err(|_| "请在 Windows 的语言设置中安装 OCR 支持的语言包。")?;
    (|| -> windows::core::Result<String> {
        let stream = InMemoryRandomAccessStream::new()?;
        let writer = DataWriter::CreateDataWriter(&stream.GetOutputStreamAt(0)?)?;
        writer.WriteBytes(png)?;
        writer.StoreAsync()?.join()?;
        writer.DetachStream()?;
        stream.Seek(0)?;
        let decoder = BitmapDecoder::CreateAsync(&stream)?.join()?;
        let bitmap = decoder.GetSoftwareBitmapAsync()?.join()?;
        let recognized = engine.RecognizeAsync(&bitmap)?.join()?;
        Ok(recognized.Text()?.to_string())
    })()
    .map_err(|_| "系统无法识别这张截图。过大的长图可先裁剪后识别。".into())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn recognize(_: &[u8]) -> Result<String> {
    Err("此系统暂未提供文字识别。".into())
}
