import CoreGraphics
import CoreImage
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Match conversation intake without changing files or already-recorded outgoing intents.
enum ConversationImagePreparation {
    static let maximumImageBytes = 3 * 1024 * 1024
    private static let maximumWorkingDimension = 4096
    private static let validationDimension = 64
    private static let jpegQualities = [0.85, 0.65, 0.45]
    private static let downscaleNumerator = 3
    private static let downscaleDenominator = 4
    enum Failure: LocalizedError {
        case unreadable, cannotFit
        var errorDescription: String? {
            switch self {
            case .unreadable: "This photo could not be read. Choose another photo. Your draft is kept."
            case .cannotFit: "These photos could not fit in one message. Remove a photo and try again. Your draft is kept."
            }
        }
    }
    /// The observer lets the host test pin the executor boundary around actual image work.
    nonisolated static func prepare(_ pieces: [ConversationSend.Piece], alreadyPrepared: [ConversationSend.Piece] = [],
                                    imageWorkStarted: @escaping @Sendable () -> Void = {}) async throws -> [ConversationSend.Piece] {
        try await Task.detached(priority: .userInitiated) {
            try prepareImages(pieces, alreadyPrepared: alreadyPrepared, imageWorkStarted: imageWorkStarted)
        }.value
    }
    /// ImageIO can downsample a Files URL without loading its original bytes into Data.
    nonisolated static func prepareFile(_ url: URL,
        imageWorkStarted: @escaping @Sendable () -> Void = {}) async throws -> ConversationSend.Piece {
        try await Task.detached(priority: .userInitiated) {
            imageWorkStarted()
            return try readPhoto(url, options: [], render: thumbnail).piece
        }.value
    }

    /// Keep compressed bytes until the total is known. Only the final
    /// message needs base64 strings, which cost a third more than the photo files.
    struct Photo: Sendable {
        let data: Data
        let mediaType: String
        let fileName: String

        var piece: ConversationSend.Piece {
            let piece = ConversationSend.Piece(piece: "image", data: data.base64EncodedString(),
                                               mediaType: mediaType, fileName: fileName)
            return sized(piece, data: data)
        }
    }

    private static func readPhoto(_ url: URL, options: Data.ReadingOptions,
                                  render: (CGImageSource, Int) -> CGImage?) throws -> Photo {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              CGImageSourceGetCount(source) > 0,
              autoreleasepool(invoking: { thumbnail(source, side: validationDimension) != nil }) else { throw Failure.unreadable }
        if let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= maximumImageBytes {
            let data = try Data(contentsOf: url, options: options)
            if let mediaType = supportedMediaType(data) {
                return Photo(data: data, mediaType: mediaType, fileName: url.lastPathComponent)
            }
        }
        return Photo(data: try jpeg(source, budget: maximumImageBytes, render: render),
                     mediaType: "image/jpeg", fileName: url.deletingPathExtension().lastPathComponent + ".jpg")
    }

    static func readSharedPhoto(_ url: URL) async throws -> Photo {
        try await Task.detached(priority: .userInitiated) {
            // Only the extension owns a private, immutable copy of the file.
            try readPhoto(url, options: .mappedIfSafe, render: shareImage)
        }.value
    }

    static func prepareSharedPhotos(_ photos: [Photo]) async throws -> [ConversationSend.Piece] {
        try await Task.detached(priority: .userInitiated) {
            let limit = try budget(for: photos.map { $0.data.count })
            return try photos.map { photo in
                try autoreleasepool {
                    guard photo.data.count > limit else {
                        var piece = photo.piece
                        if photos.count > 1 { piece.fileName = normalizedName(photo.fileName, mediaType: photo.mediaType) }
                        return piece
                    }
                    let options = [kCGImageSourceShouldCache: false] as CFDictionary
                    guard let source = CGImageSourceCreateWithData(photo.data as CFData, options) else { throw Failure.unreadable }
                    return jpegPiece(.init(piece: "image", fileName: photo.fileName),
                                     data: try jpeg(source, budget: limit, render: shareImage))
                }
            }
        }.value
    }

    private static func budget(for sizes: some Collection<Int>) throws -> Int {
        guard sizes.reduce(0, +) > maximumImageBytes else { return maximumImageBytes }
        let limit = maximumImageBytes / sizes.count
        guard limit > 0 else { throw Failure.cannotFit }
        return limit
    }

    private nonisolated static func prepareImages(_ pieces: [ConversationSend.Piece], alreadyPrepared: [ConversationSend.Piece],
                                                  imageWorkStarted: @Sendable () -> Void) throws -> [ConversationSend.Piece] {
        let indices = pieces.indices.filter { pieces[$0].piece == "image" }
        guard !indices.isEmpty else { return pieces }
        var result = pieces
        var sources: [Int: CGImageSource] = [:]
        var bytes: [Int: Data] = [:]
        var sizes: [Int: Int] = [:]
        for index in indices {
            guard let encoded = pieces[index].data else { throw Failure.unreadable }
            if alreadyPrepared.contains(pieces[index]) {
                sizes[index] = encoded.utf8.count / 4 * 3 - (encoded.hasSuffix("==") ? 2 : encoded.hasSuffix("=") ? 1 : 0)
                continue
            }
            guard let data = Data(base64Encoded: encoded) else { throw Failure.unreadable }
            bytes[index] = data
            sizes[index] = data.count
            imageWorkStarted()
            guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                  CGImageSourceGetCount(source) > 0,
                  thumbnail(source, side: validationDimension) != nil else { throw Failure.unreadable }
            sources[index] = source
            bytes[index] = data
            if let mediaType = supportedMediaType(data) {
                result[index].mediaType = mediaType
                result[index].fileName = normalizedName(pieces[index].fileName ?? "Photo", mediaType: mediaType)
                result[index] = sized(result[index], data: data)
            } else {
                let converted = try jpeg(source, budget: maximumImageBytes)
                bytes[index] = converted
                sizes[index] = converted.count
                result[index] = jpegPiece(pieces[index], data: converted)
            }
        }
        let limit = try budget(for: sizes.values)
        for index in indices where sizes[index]! > limit {
            imageWorkStarted()
            guard let original = bytes[index] ?? pieces[index].data.flatMap({ Data(base64Encoded: $0) }),
                  let source = sources[index] ?? CGImageSourceCreateWithData(original as CFData, nil) else { throw Failure.unreadable }
            result[index] = jpegPiece(pieces[index], data: try jpeg(source, budget: limit))
        }
        return result
    }
    private static func normalizedName(_ name: String, mediaType: String) -> String {
        let fileExtension = ["image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp"][mediaType]!
        return (name as NSString).deletingPathExtension + "." + fileExtension
    }

    private static func jpegPiece(_ piece: ConversationSend.Piece, data: Data) -> ConversationSend.Piece {
        var result = piece
        result.data = data.base64EncodedString()
        result.mediaType = "image/jpeg"
        result.fileName = ((piece.fileName ?? "Photo") as NSString).deletingPathExtension + ".jpg"
        return sized(result, data: data)
    }
    /// The size the photo shows at: its pixels, turned by its orientation.
    private static func sized(_ piece: ConversationSend.Piece, data: Data) -> ConversationSend.Piece {
        var result = piece
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int, width > 0, height > 0 else { return result }
        // Orientations 5 to 8 turn the picture a quarter.
        let turned = (properties[kCGImagePropertyOrientation] as? Int ?? 1) >= 5
        result.width = turned ? height : width
        result.height = turned ? width : height
        return result
    }
    private static func supportedMediaType(_ data: Data) -> String? {
        if data.starts(with: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) { return "image/png" }
        if data.starts(with: [0xff, 0xd8, 0xff]) { return "image/jpeg" }
        if data.starts(with: Data("GIF87a".utf8)) || data.starts(with: Data("GIF89a".utf8)) { return "image/gif" }
        if data.starts(with: Data("RIFF".utf8)), data.count >= 12, data[8..<12] == Data("WEBP".utf8) { return "image/webp" }
        return nil
    }
    private static func thumbnail(_ source: CGImageSource, side: Int) -> CGImage? {
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: side]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }
    /// A full-size ImageIO thumbnail can allocate several decoded frames. Draw
    /// overlapping bands into one output instead. Clip the overlap after scaling
    /// so the high-quality filter has pixels on both sides of each boundary.
    static func shareImage(_ source: CGImageSource, side: Int) -> CGImage? {
        guard let raw = CGImageSourceCreateImageAtIndex(source, 0, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        let orientation = properties?[kCGImagePropertyOrientation] as? Int32 ?? 1
        if orientation == 1, max(raw.width, raw.height) == side { return raw }
        let transform = orientation == 1 ? CGAffineTransform.identity
            : CIImage(cgImage: raw).orientationTransform(forExifOrientation: orientation)
        let bounds = CGRect(x: 0, y: 0, width: raw.width, height: raw.height).applying(transform)
        let scale = CGFloat(side) / max(bounds.width, bounds.height)
        let width = max(1, Int((bounds.width * scale).rounded()))
        let height = max(1, Int((bounds.height * scale).rounded()))
        // Let the JPEG encoder composite transparency exactly as it does for ImageIO thumbnails.
        let alpha: CGImageAlphaInfo = switch raw.alphaInfo {
        case .none, .noneSkipFirst, .noneSkipLast: .noneSkipFirst
        default: .premultipliedFirst
        }
        func bitmap(_ space: CGColorSpace) -> CGContext? {
            CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                      space: space, bitmapInfo: alpha.rawValue)
        }
        // Some RGB profiles cannot back an 8-bit context.
        let preferred = raw.colorSpace.flatMap { $0.model == .rgb ? bitmap($0) : nil }
        guard let context = preferred ?? bitmap(CGColorSpaceCreateDeviceRGB()) else { return nil }
        context.interpolationQuality = .high
        context.setShouldAntialias(false)
        context.scaleBy(x: CGFloat(width) / bounds.width, y: CGFloat(height) / bounds.height)
        context.concatenate(transform)
        // Cover three output pixels on either side, plus two source rows for rounding.
        let overlap = Int(ceil(3 / scale)) + 2
        let rows = 256
        for start in stride(from: 0, to: raw.height, by: rows) {
            let drawn = autoreleasepool {
                let end = min(start + rows, raw.height)
                let top = max(0, start - overlap)
                let bottom = min(raw.height, end + overlap)
                let crop = CGRect(x: 0, y: top, width: raw.width, height: bottom - top)
                guard let band = raw.cropping(to: crop) else { return false }
                context.saveGState()
                context.clip(to: CGRect(x: 0, y: raw.height - end, width: raw.width, height: end - start))
                context.draw(band, in: CGRect(x: 0, y: raw.height - bottom, width: raw.width, height: bottom - top))
                context.restoreGState()
                return true
            }
            guard drawn else { return nil }
        }
        return context.makeImage()
    }

    private static func jpeg(_ source: CGImageSource, budget: Int,
                             render: (CGImageSource, Int) -> CGImage? = thumbnail) throws -> Data {
        guard let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int else { throw Failure.unreadable }
        var side = min(maximumWorkingDimension, max(width, height))
        while side > 0 {
            let encoded: Data? = try autoreleasepool {
                guard let image = render(source, side) else { throw Failure.unreadable }
                for quality in jpegQualities {
                    let data = NSMutableData()
                    guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { throw Failure.unreadable }
                    CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
                    guard CGImageDestinationFinalize(destination) else { throw Failure.unreadable }
                    if data.length <= budget { return data as Data }
                }
                return nil
            }
            if let encoded { return encoded }
            side = side > 1 ? max(1, side * downscaleNumerator / downscaleDenominator) : 0
        }
        throw Failure.cannotFit
    }
}
