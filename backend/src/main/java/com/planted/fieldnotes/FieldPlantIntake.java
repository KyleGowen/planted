package com.planted.fieldnotes;

import com.planted.fieldnotes.PlantIdentification.Photo;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;

import javax.imageio.ImageIO;
import javax.imageio.stream.MemoryCacheImageInputStream;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;

@Service
class FieldPlantIntake {
    private final JdbcTemplate db;
    private final PlantIdentification identification;
    private final String userId;

    FieldPlantIntake(JdbcTemplate db, PlantIdentification identification,
                     @Value("${planted.user.default-id:default}") String userId) {
        this.db = db;
        this.identification = identification;
        this.userId = userId;
    }

    PlantIdentification.Proposal identify(MultipartFile file, MultipartFile detailPhoto, String clues) throws IOException {
        String context = text(clues, 300, "Identification clues");
        Photo photo = read(file);
        List<Photo> photos = detailPhoto == null ? List.of(photo) : List.of(photo, read(detailPhoto));
        return identification.identify(photos, context);
    }

    @Transactional
    public long save(UUID request, MultipartFile file, String rawName, String rawSpecies,
                     String rawLocation, String rawNote, boolean unknownSpecies) throws IOException {
        String name = text(rawName, 100, "Name");
        String species = text(rawSpecies, 120, "Species");
        String location = text(rawLocation, 100, "Location");
        String note = text(rawNote, 180, "Note");
        if (species == null && !unknownSpecies)
            throw new IllegalArgumentException("Enter a species or choose to leave it unknown.");
        if (species != null && unknownSpecies)
            throw new IllegalArgumentException("Choose a species or leave it unknown, not both.");
        if (name == null && species == null)
            throw new IllegalArgumentException("Give the plant a name so you can find it again.");
        Photo photo = read(file);
        String fingerprint = fingerprint(photo.bytes(), name, species, location, note);
        db.update("""
            insert into field_plant_intakes(id,fingerprint,photo,mime) values(?,?,?,?)
            on conflict(id) do nothing
            """, request, fingerprint, photo.bytes(), photo.mime());
        Intake receipt = db.queryForObject("""
            select plant_id,fingerprint from field_plant_intakes where id=? for update
            """, (rs, n) -> new Intake(rs.getObject(1, Long.class), rs.getString(2)), request);
        if (receipt == null || !receipt.fingerprint().equals(fingerprint))
            throw new IllegalArgumentException("This request ID belongs to a different plant.");
        if (receipt.plant() != null) return receipt.plant();

        Long plant = db.queryForObject("""
            insert into plants(user_id,name,species_label,location,status,field_identity_confirmed)
            values(?,?,?,?,'ACTIVE',true) returning id
            """, Long.class, userId, name, species, location);
        Long image = db.queryForObject("""
            insert into plant_images(plant_id,image_type,storage_type,storage_path,mime_type,captured_at)
            values(?,'ORIGINAL_UPLOAD','URL',?,?,now()) returning id
            """, Long.class, plant, "/api/field-notes/creation-photos/" + request, photo.mime());
        db.update("update plants set primary_image_id=? where id=?", image, plant);
        db.update("insert into plant_history_entries(plant_id,note_text,image_id) values(?,?,?)", plant, note, image);
        db.update("insert into plant_reminder_state(plant_id) values(?) on conflict(plant_id) do nothing", plant);
        db.update("update field_plant_intakes set plant_id=? where id=?", plant, request);
        return plant;
    }

    Optional<Photo> media(UUID id) {
        return db.query("select photo,mime from field_plant_intakes where id=? and plant_id is not null",
            (rs, n) -> new Photo(rs.getBytes(1), rs.getString(2)), id).stream().findFirst();
    }

    private record Intake(Long plant, String fingerprint) {}

    static Photo read(MultipartFile file) throws IOException {
        if (file == null || file.isEmpty()) throw new IllegalArgumentException("Choose a plant photo.");
        if (file.getSize() > 8L * 1024 * 1024)
            throw new IllegalArgumentException("Choose a photo no larger than 8 MB.");

        byte[] bytes = file.getBytes();
        // Read only image metadata, not unbounded pixels. Ignore the name/browser's MIME.
        try (var stream = new MemoryCacheImageInputStream(new ByteArrayInputStream(bytes))) {
            var readers = ImageIO.getImageReaders(stream);
            if (readers.hasNext()) {
                var reader = readers.next();
                try {
                    reader.setInput(stream, true, true);
                    String type = reader.getFormatName().toLowerCase(Locale.ROOT);
                    if (type.equals("jpeg") || type.equals("png")) {
                        long pixels = (long) reader.getWidth(0) * reader.getHeight(0);
                        if (pixels <= 0 || pixels > 60_000_000L)
                            throw new IllegalArgumentException("Choose a smaller photo.");
                        return new Photo(bytes, "image/" + type);
                    }
                } finally {
                    reader.dispose();
                }
            }
        } catch (IOException broken) {
            throw new IllegalArgumentException("This photo could not be read. Try a different JPEG or PNG.");
        }
        throw new IllegalArgumentException("Choose a JPEG or PNG photo.");
    }

    private static String text(String raw, int max, String label) {
        if (raw == null || raw.isBlank()) return null;
        String value = raw.strip();
        if (value.codePointCount(0, value.length()) > max)
            throw new IllegalArgumentException(label + " must be " + max + " characters or fewer.");
        if (value.indexOf('\0') >= 0) throw new IllegalArgumentException(label + " contains an unsupported character.");
        return value;
    }

    private static String fingerprint(byte[] photo, String... metadata) {
        try {
            MessageDigest hash = MessageDigest.getInstance("SHA-256");
            for (String value : metadata) {
                if (value != null) hash.update(value.getBytes(StandardCharsets.UTF_8));
                hash.update((byte) 0);
            }
            hash.update(photo);
            return HexFormat.of().formatHex(hash.digest());
        } catch (NoSuchAlgorithmException impossible) {
            throw new AssertionError(impossible);
        }
    }
}
